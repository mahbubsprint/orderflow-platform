import Fastify from "fastify";
import envSchema from "env-schema";
import closeWithGrace from "close-with-grace";
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";

// Every setting in one place: type, allowed values, default (12-factor: from the environment)
const configSchema = {
  type: "object",
  // Keep only these keys, not the whole environment (so logs never dump other env vars)
  additionalProperties: false,
  properties: {
    PORT: { type: "integer", minimum: 1, maximum: 65535, default: 3000 },
    LOG_LEVEL: {
      type: "string",
      enum: ["fatal", "error", "warn", "info", "debug", "trace"],
      default: "info",
    },
    MAX_ORDER_QTY: { type: "integer", minimum: 1, default: 10 },
  },
};

// Fail fast: check every setting at startup, report all problems at once, then exit
let env;
try {
  env = envSchema({ schema: configSchema });
} catch (err) {
  const errors = err.errors?.map((e) => `${e.instancePath.slice(1)} ${e.message}`) ?? [err.message];
  console.error(JSON.stringify({ level: "fatal", msg: "invalid config", errors }));
  process.exit(1);
}

const config = {
  port: env.PORT,
  logLevel: env.LOG_LEVEL,
  maxOrderQty: env.MAX_ORDER_QTY,
};

// Fastify logs one JSON line per request (pino); level set by LOG_LEVEL
const app = Fastify({ logger: { level: config.logLevel } });
app.log.info({ config }, "starting with config");

// Inside Kubernetes the hostname is the Pod name
const podName = hostname();

// Tag every response with the Pod that served it
app.addHook("onSend", async (request, reply) => {
  reply.header("x-served-by", podName);
});

// In-memory store. Lost on restart; a database replaces it in Stage 6.
const orders = [];

const createOrderSchema = {
  body: {
    type: "object",
    required: ["item", "qty"],
    additionalProperties: false,
    properties: {
      item: { type: "string", minLength: 1 },
      qty: { type: "integer", minimum: 1, maximum: config.maxOrderQty },
    },
  },
};

// Health endpoints for Kubernetes probes (Stage 4 step 2). Internal only, never exposed by Ingress.
// logLevel "warn": no request log line for every probe call (noise every few seconds)
const healthRoute = { logLevel: "warn" };

// Liveness: is the process alive? No dependency checks (a DB outage must not restart every Pod)
app.get("/livez", healthRoute, async () => ({ status: "ok" }));

// Readiness: can this Pod take traffic? Stage 6 adds the database check here.
// While shutting down, Fastify answers 503 on every route by itself (return503OnClosing).
app.get("/readyz", healthRoute, async () => ({ status: "ok" }));

app.get("/orders", async () => orders);

app.post("/orders", { schema: createOrderSchema }, async (request, reply) => {
  const order = {
    id: randomUUID(),
    ...request.body,
    createdAt: new Date().toISOString(),
  };
  orders.push(order);
  return reply.code(201).send(order);
});

// Graceful shutdown on SIGTERM (Kubernetes) or SIGINT (Ctrl+C), and on a crash:
// stop taking new requests, finish the ones in progress, then exit.
// delay: give up after 10s and exit 1, well before Kubernetes kills us at 30s.
closeWithGrace({ delay: 10_000, logger: app.log }, async ({ signal, err }) => {
  if (err) {
    app.log.fatal({ err }, "crashed, shutting down");
  } else {
    app.log.info({ signal }, "shutting down");
  }
  await app.close();
});

// 0.0.0.0 = listen on all network interfaces, needed inside a container
await app.listen({ port: config.port, host: "0.0.0.0" });
