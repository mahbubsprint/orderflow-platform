import Fastify from "fastify";
import envSchema from "env-schema";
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

app.get("/healthz", async () => ({ status: "ok", pod: podName }));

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

// 0.0.0.0 = listen on all network interfaces, needed inside a container
await app.listen({ port: config.port, host: "0.0.0.0" });
