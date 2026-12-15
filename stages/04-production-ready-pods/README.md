# Stage 4: Production-ready Pods

## Goal
Make each Orders Pod safe to run in production:
- clean shutdown and health endpoints
- probes
- requests and limits
- a locked-down securityContext
- a pinned base image
- a local registry
- tests and lint

## Why
- Stage 3 runs, but Kubernetes knows almost nothing about the app. Two things it can't do:
  - stop it cleanly
  - tell a hung app from a healthy one
- The Pods have no resource limits, run with default security, and use a floating image tag.
- `CLAUDE.md` Production standards require all of this from Stage 4.

| Step | Owner | What |
|---|---|---|
| 1 | [Dev] | Graceful shutdown, `/livez` and `/readyz` (version 1.3.0) |
| 2 | [Dev] | Probes (startup, readiness, liveness) and a `preStop` pause |
| 3 | [Dev] | Requests and limits |
| 4 | [Dev] | securityContext, `enableServiceLinks: false`, `automountServiceAccountToken: false` |
| 5 | [Dev] | Base image pinned by digest |
| 6 | [Platform] | Local registry replaces `kind load` |
| 7 | [Dev] | Tests and lint |

## Concepts

### How Kubernetes stops a Pod
```
kubectl rollout / scale down / node drain
        │
        ▼
Pod marked "Terminating" ──► removed from the Service endpoints (traffic stops, takes a moment)
        │
        ▼
preStop hook (if any)                     ← step 2
        │
        ▼
SIGTERM sent to the container             ← "please stop"
        │
        ▼
wait up to terminationGracePeriodSeconds (default 30s)
        │
        ▼
SIGKILL if still running                  ← "stop now", no cleanup
```

| Term | Meaning |
|---|---|
| SIGTERM | Polite stop request. The app can clean up first |
| SIGKILL | Forced stop. The process can't catch it, and in-flight work is lost |
| PID 1 | The first process in the container. Linux ignores signals it has no handler for |
| Graceful shutdown | Stop taking new requests, finish the current ones, close, then exit 0 |

Why the old app was slow to stop: Node ran as PID 1 with no SIGTERM handler, so the
signal was ignored, Kubernetes waited the full 30s, and then sent SIGKILL.

### Liveness vs readiness
| Endpoint | Question | Fails when | Kubernetes action (step 2) |
|---|---|---|---|
| `/livez` | Is the process alive? | Hung or deadlocked | Restarts the container |
| `/readyz` | Can it take traffic now? | Shutting down; later, DB down | Removes the Pod from the Service, with no restart |

Rule: liveness never checks dependencies. If the database goes down and liveness checks
it, Kubernetes restarts every Pod at once, and that doesn't fix the database.

Restaurant: liveness asks "is the cook awake?" (if not, replace the cook). Readiness asks
"can the cook take a new order?" (if not, send orders to another cook for now).

### Review pause: how real teams work

#### Who owns what
```
                         ┌──────────────────────────── Platform team ────────────────────────────┐
                         │ clusters, ingress, registry, CI templates, GitOps repo, policies,     │
                         │ monitoring, secrets store. Gives teams a "paved road".                │
                         └───────────────────────────────────────────────────────────────────────┘
     Orders team                 Payments team                Inventory team
   ┌──────────────────┐        ┌──────────────────┐        ┌──────────────────┐
   │ repo: orders     │        │ repo: payments   │        │ repo: inventory  │
   │ code, tests,     │        │ code, tests,     │        │ code, tests,     │
   │ Dockerfile,      │        │ Dockerfile,      │        │ Dockerfile,      │
   │ Helm chart/values│        │ Helm chart/values│        │ Helm chart/values│
   │ API contract     │        │ API contract     │        │ event schema     │
   └────────┬─────────┘        └────────┬─────────┘        └────────┬─────────┘
            └──────── talk only through contracts ──────────────────┘
               HTTP: OpenAPI spec      events: AsyncAPI / schema registry
```
- Teams don't call each other's code. They agree on **contracts** (API and event schemas)
  and keep them backward compatible: add fields freely, remove only after all callers move.
- Each team deploys **on its own schedule**. Nobody waits for a "big release day".

#### From laptop to production
```
 LAPTOP (no Kubernetes for most devs)
   node server.js  +  docker compose (Postgres, Kafka)  +  mocks for other teams' services
   unit tests, lint
        │ git push, open PR
        ▼
 CI (GitHub Actions / GitLab CI), on every PR
   lint ─► tests ─► build image ─► scan (vulnerabilities) ─► push to registry (tag = git SHA)
        │ PR reviewed and merged
        ▼
 GitOps repo  (desired state of every environment, one folder per env)
   CI bumps the image tag for "dev"
        │ Argo CD / Flux watches the repo and applies it (nobody runs kubectl in prod)
        ▼
 DEV cluster (shared) ── all teams' latest versions together ── integration tests
        │ promote: PR that copies the tag to "staging"
        ▼
 STAGING cluster (prod-like) ── end-to-end tests, load tests
        │ promote: PR + approval
        ▼
 PROD cluster ── canary (5% traffic) ─► watch metrics ─► 100%, or automatic rollback
```

#### Where does the platform team run things: laptop or cloud?
**Cloud.** Every shared environment (dev, staging, prod) is a cloud Kubernetes cluster:
EKS (AWS), GKE (Google) or AKS (Azure). The platform team runs and manages them. Locally,
platform engineers use kind only to try a platform change before rolling it out to the cloud.
```
 Laptop (each person)                    Cloud (managed by Platform team)
 ┌──────────────────────────┐           ┌──────────────────────────────────────┐
 │ Developer:               │  push →   │ dev cluster      all services, shared│
 │  own service + compose   │  CI/CD    │ staging cluster  copy of prod        │
 │  (Postgres, Kafka local) │ ────────► │ prod cluster     real customers      │
 │ Platform engineer:       │           │ Platform runs: gateway, Kafka, DBs,  │
 │  kind, to test changes   │           │ monitoring, Argo CD                  │
 └──────────────────────────┘           └──────────────────────────────────────┘
```
| Who | Laptop | Cloud |
|---|---|---|
| Developer | Only their own service, plus its dependencies in docker compose | Their service runs there after CI/CD. They read logs and metrics, and don't manage clusters |
| Platform engineer | kind, for testing platform changes | Runs and manages everything shared: clusters, gateway, brokers, databases, monitoring, the deployment pipeline |

**In this project, kind on the laptop stands in for the cloud clusters** (no cloud cost):
| Real life | Here |
|---|---|
| Cloud dev and prod clusters (EKS/GKE/AKS) | kind cluster(s) |
| Cloud registry (ECR/GCR/ACR) | Local registry (step 6) |
| Managed databases and brokers, or operators | Operators in kind |

**kind vs kubectl:**
| Tool | Job | Real-life equivalent |
|---|---|---|
| kind | **Creates** the cluster (nodes as Docker containers) | `eksctl` / Terraform creating an EKS cluster |
| kubectl | **Talks to** an existing cluster (apply, get, logs) | Same `kubectl`, unchanged: only the context differs (`kind-orderflow` vs an EKS context) |

With GitOps, Argo CD does the deploys, and kubectl stays for inspecting and debugging.
Restaurant: kind builds the kitchen, and kubectl gives orders inside it.

Rule: with the Platform hat on, treat kind as the cloud (changes only through Git and
Argo CD). With the Dev hat on, work on the laptop with compose.

Restaurant: the developer is a chef testing a recipe at home. The platform engineer runs
the real restaurant kitchen (the cloud). Here, a room of the house plays the restaurant, and
it is run by restaurant rules.

#### Without a cloud, how real is it?
kind gives about 80% of real behaviour. The other 20% needs a real cloud, so the plan adds
a short cloud stage (create, test, destroy).

| Same as cloud on kind | Only in a real cloud |
|---|---|
| Kubernetes API, kubectl, controllers | `type: LoadBalancer` with a real public IP and cloud load balancer |
| Rollouts, probes, shutdown, limits | Real HTTPS certificates on a real domain |
| Operators (Postgres, Kafka, RabbitMQ, NATS) | Cloud identity for Pods (IRSA, Workload Identity) |
| Replication, failover (stop a node container) | Node autoscaling with new VMs (Karpenter, Cluster Autoscaler) |
| Helm, Argo CD, GitOps | Zonal cloud disks, multi-zone failure |
| Gateway, NetworkPolicy, RBAC | Real network latency, real cost |

```
kind (laptop) = dev    ── same repo, same Helm charts, Argo CD deploys both ──►  cloud = prod
                                                                                   Terraform create,
                                                                                   destroy after
```
Cloud stage: after the core services and brokers, before the load test. It covers
Terraform, real DNS and TLS, cloud identity and node autoscaling. Destroy after a few days
to keep the cost low.

Restaurant: practise in the home kitchen, then rent a real restaurant for a weekend.

#### Kubernetes topics: covered vs still to come
**Covered (Stages 0–4):** cluster and nodes, Pods, images, Deployments and ReplicaSets,
rollouts and undo, Services (ClusterIP), DNS, EndpointSlices, labels and selectors,
namespaces, ConfigMaps, owners and garbage collection, probes, graceful shutdown.

**In the roadmap:** requests and limits, securityContext (4); Gateway API, LoadBalancer (7);
Secrets, PVC, StorageClass, StatefulSet, headless Service (9); operators and CRDs (9, 12, 15, 16);
HPA, KEDA (17); RBAC, ServiceAccounts, NetworkPolicy (19).

**Missing, to add where really needed:**
| Topic | Real need | Where |
|---|---|---|
| Job, CronJob | DB migrations before deploy, nightly backups, expired-cart cleanup | Postgres stage, cart stage |
| Init and sidecar containers | Migration before app start, log shipping | Postgres stage, observability |
| DaemonSet | One log or metrics agent per node | Observability |
| Scheduling (anti-affinity, topology spread, taints) | Kafka and Postgres replicas on different nodes | Postgres and Kafka stages |
| PodDisruptionBudget | Node drain or upgrade never takes more than 1 replica down | Stage 4 (new step), stateful stages |
| Pod Security Admission, ResourceQuota, LimitRange | Namespace refuses root Pods and Pods without limits | Stage 4 steps 3–4 |
| Cluster operations (drain, upgrade, etcd backup, control plane) | Platform upgrades nodes with no downtime, recovers the cluster | New Platform stage, before the cloud stage |
| Debugging (`kubectl debug`, port-forward, `kubectl top`) | Hardened images with no shell; real CPU and memory use | Stage 4 steps 3–5 |

Out of scope: writing an operator, multi-cluster, service mesh internals (optional later).

#### Does a developer need Kubernetes locally?
| Who | Locally | Why |
|---|---|---|
| Most app developers | **No.** App + docker compose for dependencies | Fast feedback (seconds). Kubernetes adds nothing to testing business logic |
| Developer testing against other services | Remote shared dev cluster, via Telepresence / mirrord, or a per-PR preview environment | Run one service locally while it talks to the rest in the cluster |
| Developer changing manifests or Helm values | Sometimes kind, or tools like Tilt / Skaffold | To check probes, limits and config before CI |
| Platform team | **Yes.** kind / k3d all the time | They build and test the cluster setup itself |

Kubernetes matters mainly in **dev, staging and prod clusters**. Locally it is optional.
The probes, limits and shutdown code we write still matter on the laptop, because they
are part of the app and its manifests, which every environment uses.

#### This project vs real life
| Part | Orderflow now | Real life | Stage that closes the gap |
|---|---|---|---|
| Repos | One repo, all services | Usually one repo per team/service (some use a monorepo) | Kept as a monorepo on purpose (learning) |
| Build | `docker build` by hand | CI on every PR | 13 |
| Image delivery | `kind load` | Registry, tag = git SHA | 6 (local registry), 13 |
| Deploy | `kubectl apply` by hand | Argo CD from a GitOps repo | 13 |
| Environments | One kind cluster | dev, staging, prod clusters | 13 (namespaces per env, as stand-ins) |
| Contracts | None yet (one service) | OpenAPI / event schemas | 7 (events, second service) |
| Config per env | One ConfigMap | Helm values per environment | 11 |
| Rollout safety | Probes + rolling update | + canary and automatic rollback | Not in the roadmap yet (Argo Rollouts, could join 13) |

Restaurant: each team is a kitchen station (grill, pastry), and the menu is the contract.
The platform team builds the kitchen: gas, fridges, the pass. A cook practises a dish at
home (laptop) without a full kitchen. The dish is tested in the test kitchen (dev, staging)
before it reaches guests (prod).

## Steps

> **Next:** Step 2, Part 5 (time a 1.3.0 Pod stopping), then Part 6 (zero-error rollout).
> Open: approve the roadmap draft in the root README, and decide TypeScript from Stage 5,
> GHCR instead of the local registry (step 6), and EKS or GKE.

### Step 1 [Dev]: clean shutdown and health endpoints

**The problem:**
- When Kubernetes stops a Pod, the app ignores SIGTERM. Kubernetes waits 30s and then
  kills it mid-request, so orders in progress fail and every rollout is slow.
- Kubernetes can't ask the app "are you alive?" or "can you take traffic?".

**The purpose:**
- On SIGTERM: stop taking new requests, finish the current ones, and exit in seconds.
- Add `/livez` and `/readyz` for the probes in step 2.

**If we don't:** customers get errors on every deploy, a frozen app keeps getting
traffic, and rollouts wait 30s per Pod.

**After this step:** deploys can finish with zero errors and fast rollouts, and the app can
answer "alive?" and "ready?" separately.

**Restaurant:** before, the lights went out mid-meal after 30s. Now at closing time the host
stops seating guests, the kitchen finishes the current tables, and then the door is locked.

#### Choices
| Item | Choice | Why |
|---|---|---|
| Shutdown library | `close-with-grace` 2.5.0 | From the Fastify team, with no dependencies. Handles SIGTERM, SIGINT and crashes, with a safety timeout |
| Safety timeout | 10s | Below Kubernetes' 30s, so a stuck drain exits on its own (exit 1) before SIGKILL |
| `/healthz` | Removed, replaced by `/livez` and `/readyz` | Same names Kubernetes uses for itself. Internal only, so no customer impact |
| Probe logs | Route `logLevel: "warn"` | No request log line every few seconds for each probe |
| Version | `1.3.0` (MINOR) | New features, and the customer API is unchanged |
| PID 1 helper (tini) | Not needed | Once the app has a SIGTERM handler, PID 1 receives the signal fine |

#### Part 1: install the library and bump the version
```powershell
cd app/orders
npm install close-with-grace@^2.5.0
npm version 1.3.0 --no-git-tag-version
```
| Command | What it does |
|---|---|
| `npm install close-with-grace@^2.5.0` | Adds the library to `package.json` and `package-lock.json` |
| `^2.5.0` | Any 2.x from 2.5.0 up (no breaking changes); the lock file pins the exact version |
| `npm version 1.3.0` | Sets `version` in `package.json` and `package-lock.json` |
| `--no-git-tag-version` | Don't create a git commit or tag (we commit with `/commit`) |

Result: `close-with-grace ^2.5.0` in dependencies, version `1.3.0`, 0 vulnerabilities.

#### Part 2: the code (`app/orders/server.js`)
```js
import closeWithGrace from "close-with-grace";
```
```js
// Health endpoints for Kubernetes probes (Stage 4 step 2). Internal only, never exposed by Ingress.
// logLevel "warn": no request log line for every probe call (noise every few seconds)
const healthRoute = { logLevel: "warn" };

// Liveness: is the process alive? No dependency checks (a DB outage must not restart every Pod)
app.get("/livez", healthRoute, async () => ({ status: "ok" }));

// Readiness: can this Pod take traffic? Stage 6 adds the database check here.
// While shutting down, Fastify answers 503 on every route by itself (return503OnClosing).
app.get("/readyz", healthRoute, async () => ({ status: "ok" }));
```
```js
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
```
| Line | Meaning |
|---|---|
| `import closeWithGrace` | The shutdown helper |
| `healthRoute = { logLevel: "warn" }` | Route option: only warnings and errors are logged for these routes |
| `app.get("/livez", ...)` | Always `200 {"status":"ok"}` while the process can answer |
| `app.get("/readyz", ...)` | `200` when ready. Stage 6 adds the DB check here |
| `return503OnClosing` (Fastify default) | After `app.close()` starts, every new request gets `503`, including `/readyz` |
| `closeWithGrace({...}, fn)` | Listens once for SIGTERM, SIGINT, uncaught errors and unhandled rejections, then runs `fn` |
| `delay: 10_000` | If `fn` takes more than 10s: log "killed by timeout" and exit 1 |
| `logger: app.log` | Library messages go out as pino JSON, like the rest of the logs |
| `{ signal, err }` | `signal` is set on SIGTERM or SIGINT; `err` is set on a crash |
| `app.log.fatal(...)` / `info(...)` | One clear log line on why it is stopping |
| `await app.close()` | Stops listening, closes idle keep-alive connections (`forceCloseConnections: "idle"` default), and waits for in-flight requests |
| exit code | Library exits 0 after a clean close, and 1 after a crash or timeout |

#### Part 3: local test
Windows can't send a real SIGTERM to a process (it force-kills it), and Docker Desktop was
off. So the test delivers SIGTERM to the app's listeners from inside the process. The real
signal is tested in the cluster in step 2.

```powershell
# scratch file sigterm.mjs: setTimeout(() => process.emit("SIGTERM", "SIGTERM"), 5000);
$env:PORT=3999; node --import ./sigterm.mjs server.js
curl.exe -s localhost:3999/livez
curl.exe -s localhost:3999/readyz
curl.exe -s -o NUL -w "%{http_code}" localhost:3999/healthz
```
| Command | What it does |
|---|---|
| `node --import ./sigterm.mjs server.js` | Loads the helper first, which fires SIGTERM 5s after start |
| `curl.exe -s .../livez` | Calls liveness |
| `-o NUL -w "%{http_code}"` | Discards the body and prints only the status code |

Result:
| Check | Expected | Got |
|---|---|---|
| `/livez` | `200 {"status":"ok"}`, no request log line | Same. PASS |
| `/readyz` | `200 {"status":"ok"}`, no request log line | Same. PASS |
| `/healthz` | `404` (removed) | `404`. PASS |
| `/orders` | `200`, request logged | Same. PASS |
| SIGTERM | `"signal":"SIGTERM","msg":"shutting down"`, exit 0 | Same. PASS |

### Step 2 [Dev]: probes and a pause before stopping

**The problem:**
- Kubernetes thinks "process running = healthy". It sends traffic to a Pod that is still
  starting, and keeps sending traffic to a frozen Pod.
- Removing a stopping Pod from the Service takes a moment. Requests in that moment hit a
  Pod that is already shutting down.

**The purpose:**
- Kubernetes calls `/livez` and `/readyz` regularly and acts on the answers.
- A 5s `preStop` pause runs before SIGTERM, so the Service lets go of the Pod first.

**If we don't:** requests land on Pods that aren't ready, frozen Pods get traffic forever,
and a few requests fail on every deploy.

**After this step:**
- Only ready Pods get traffic, and frozen Pods restart on their own.
- Deploys cause zero errors (proved in Part 6).
- A Pod stops in about 5s instead of 30s.

**Restaurant:**
- Startup: a new cook gets no orders until changed into uniform.
- Readiness: a busy cook gets no new orders for now.
- Liveness: a fainted cook gets replaced.
- `preStop`: the host removes a cook from the order board 5s before that cook starts closing.

#### The three probes
```
container starts
   │
   ▼
startupProbe /livez every 2s ── 15 fails (30s) ──► restart container
   │ passes once
   ▼
readinessProbe /readyz every 5s ── 2 fails ──► out of the Service (no restart), back in when it passes
livenessProbe  /livez  every 10s ── 3 fails ──► restart container
```

#### How a Pod stops now
```
delete / rollout
   │
   ├──► Pod "Terminating" ──► removed from EndpointSlice (takes ~1s to reach every node)
   │
   ▼
preStop sleep 5s        ← app still serves; new traffic already goes elsewhere
   │
   ▼
SIGTERM ──► app: "shutting down", finishes in-flight requests, exit 0   (max 10s)
   │
   ▼
done in ~5-6s (SIGKILL at 30s only if something hangs)
```

#### The Deployment changes (`manifests/deployment.yaml`)
The ConfigMap, Service and Namespace are copied from Stage 3, with only the version label
changed to `1.3.0`. Changed Deployment lines:
```yaml
    app.kubernetes.io/version: "1.3.0"          # metadata and template labels
    spec:
      # Shutdown budget: preStop 5s + app drain (max 10s) = 15s, well under 30s
      terminationGracePeriodSeconds: 30
      containers:
        - name: orders
          image: orders:1.3.0
          ...
          startupProbe:
            httpGet:
              path: /livez
              port: http
            periodSeconds: 2
            failureThreshold: 15
          readinessProbe:
            httpGet:
              path: /readyz
              port: http
            periodSeconds: 5
            timeoutSeconds: 1
            failureThreshold: 2
          livenessProbe:
            httpGet:
              path: /livez
              port: http
            periodSeconds: 10
            timeoutSeconds: 2
            failureThreshold: 3
          lifecycle:
            preStop:
              sleep:
                seconds: 5
```
| Line | Meaning |
|---|---|
| `terminationGracePeriodSeconds: 30` | Max time from "Terminating" to SIGKILL, including preStop. Default 30, written out so the budget is visible |
| `startupProbe` | Runs first. Liveness and readiness don't start until it passes once |
| `httpGet.path` / `port: http` | The kubelet calls `GET http://<pod-ip>:3000/livez`. A status from 200 to 399 is success. Uses the named port |
| `periodSeconds: 2` | Check every 2s |
| `failureThreshold: 15` | 15 fails in a row = 30s to start, then restart. Protects slow starts from liveness killing them |
| `readinessProbe` → `/readyz` | Fails → Pod marked not ready → removed from the EndpointSlice. No restart |
| `periodSeconds: 5`, `failureThreshold: 2` | Out of the Service within about 10s of a problem |
| `timeoutSeconds: 1` | No answer within 1s counts as a fail (1 is the default) |
| `livenessProbe` → `/livez` | Fails 3 times in a row → kubelet restarts the container |
| `periodSeconds: 10`, `timeoutSeconds: 2`, `failureThreshold: 3` | About 30s of being stuck before a restart. Loose on purpose: a wrong restart is worse than a slow one |
| `lifecycle.preStop.sleep.seconds: 5` | Built-in sleep, so no shell or `sleep` binary is needed in the image (GA in Kubernetes 1.34). Runs before SIGTERM |
| `initialDelaySeconds` | Not used: the startupProbe replaces it |

Check (done): `kubectl apply --dry-run=server -f stages/04-production-ready-pods/manifests/`
gave all 4 objects as valid.

#### Part 1: build and load 1.3.0
```powershell
kubectl config current-context
docker build -t orders:1.3.0 app/orders
kind load docker-image orders:1.3.0 --name orderflow
```
| Command | What it does |
|---|---|
| `kubectl config current-context` | Must print `kind-orderflow` |
| `docker build -t orders:1.3.0 app/orders` | Builds the image from `app/orders/Dockerfile` |
| `kind load docker-image ... --name orderflow` | Copies the image into every kind node (stand-in for a registry, closed in step 6) |

#### Part 2: before, time a 1.2.1 Pod stopping
The 1.2.1 Pods have no SIGTERM handler, so expect about 30s.
```powershell
kubectl get pods -l app.kubernetes.io/name=orders
$pod = kubectl get pods -l app.kubernetes.io/name=orders -o jsonpath='{.items[0].metadata.name}'
Measure-Command { kubectl delete pod $pod } | Select-Object TotalSeconds
```
| Command | What it does |
|---|---|
| `$pod = ...` | Saves the first Pod's name in a PowerShell variable (a placeholder like `<pod>` fails: PowerShell reads `<` as an operator) |
| `-o jsonpath='{.items[0].metadata.name}'` | Prints only the name of the first Pod in the list |
| `Measure-Command { ... }` | PowerShell: runs the command and measures how long it takes |
| `kubectl delete pod <name>` | Deletes and waits until the Pod is fully gone (`--wait=true` default). The ReplicaSet creates a replacement |
| `Select-Object TotalSeconds` | Shows only the seconds |

Result: **31.13s**. That is 30s of `terminationGracePeriodSeconds` with SIGTERM ignored,
then SIGKILL, plus about 1s of API work. Every Pod stop paid this price before step 1.

#### Part 3: apply and roll out
```powershell
kubectl apply -f stages/04-production-ready-pods/manifests/
kubectl rollout status deployment orders
kubectl get pods -L app.kubernetes.io/version
```
| Command | What it does |
|---|---|
| `kubectl apply -f <folder>/` | Applies every file in the folder |
| `kubectl rollout status deployment orders` | Waits until all 3 new Pods are ready. Slow here: each old 1.2.1 Pod still takes 30s to stop |
| `-L app.kubernetes.io/version` | Adds a column with the version label |

Result (three `get pods` runs, about 10-20s apart):
| What we saw | Why |
|---|---|
| New ReplicaSet `f799c7558`: 3 Pods on 1.3.0, started 3s apart | Each new Pod became Ready within seconds (startupProbe, then readinessProbe passed), so the next one could start |
| `successfully rolled out` while 3 old Pods were still `Terminating` | The rollout is done when the new Pods are available. Old terminating Pods are already out of the Service |
| Old Pods `1/1 Terminating` for about 30s | 1.2.1 ignores SIGTERM, so the kubelet waits the full grace period |
| Last old Pod `0/1 Error` | SIGKILL after 30s: the container died with exit code 137 (128 + signal 9), which shows as `Error`. A clean exit 0 shows as `Completed` |
| Then only the 3 new Pods | The old Pods were removed. Old ReplicaSet `596c795b46` kept at 0 for `rollout undo` |

#### Part 4: see the probes working
```powershell
$pod = kubectl get pods -l app.kubernetes.io/name=orders -o jsonpath='{.items[0].metadata.name}'
kubectl describe pod $pod
kubectl get pod $pod -o jsonpath='{.status.conditions}'
```
| Command | What it does |
|---|---|
| `kubectl describe pod` | Shows `Liveness:`, `Readiness:`, `Startup:` lines with every setting, plus events |
| `-o jsonpath='{.status.conditions}'` | Shows `PodScheduled`, `Initialized`, `ContainersReady`, `Ready`. `Ready` comes from the readinessProbe |

Look for: `Ready: True` and `Restart Count: 0`, with no `Unhealthy` events.

#### Part 5: after, time a 1.3.0 Pod stopping
Terminal 2 (follow the logs of the Pod you will delete):
```powershell
$pod = kubectl get pods -l app.kubernetes.io/name=orders -o jsonpath='{.items[0].metadata.name}'
kubectl logs -f $pod
```
Terminal 1 (same command picks the same Pod: the list is sorted by name):
```powershell
$pod = kubectl get pods -l app.kubernetes.io/name=orders -o jsonpath='{.items[0].metadata.name}'
Measure-Command { kubectl delete pod $pod } | Select-Object TotalSeconds
```
| Command | What it does |
|---|---|
| `kubectl logs -f <pod>` | Streams the Pod's logs live until it stops |

Expect about 5-6s. Terminal 2 shows `"signal":"SIGTERM","msg":"shutting down"` (a real
SIGTERM this time), then the stream ends.

#### Part 6: zero errors during a rollout
Terminal 2 (in-cluster client: 60s of requests through the Service, counting failures):
```powershell
kubectl run load --rm -it --restart=Never --image=busybox:1.37 -- sh -c 'ok=0; fail=0; end=$(( $(date +%s) + 60 )); while [ $(date +%s) -lt $end ]; do if wget -q -O /dev/null -T 2 http://orders/orders; then ok=$((ok+1)); else fail=$((fail+1)); fi; done; echo ok=$ok fail=$fail'
```
Terminal 1, right after it starts:
```powershell
kubectl rollout restart deployment orders
kubectl rollout status deployment orders
```
| Command | What it does |
|---|---|
| `kubectl run load` | Creates a one-off Pod named `load` in `orderflow` |
| `--rm -it --restart=Never` | Interactive, a plain Pod (no restarts), deleted at the end |
| `--image=busybox:1.37` | Small image with `sh` and `wget` |
| `sh -c '...'` | Loops for 60s: each request is a new connection to `http://orders/orders` |
| `wget -q -O /dev/null -T 2` | Quiet, discard the body, 2s timeout. Exit code non-zero = failed request |
| `echo ok=$ok fail=$fail` | Prints the totals at the end |
| `kubectl rollout restart` | Replaces all 3 Pods one by one (same version) |

Expect `fail=0`. All 3 Pods get replaced while requests keep flowing.

## Inspect

### Part 1: probe settings with defaults filled in
```powershell
kubectl get deployment orders -o jsonpath='{.spec.template.spec.containers[0].livenessProbe}'
kubectl get deployment orders -o jsonpath='{.spec.template.spec.containers[0].lifecycle}'
```
| Command | What it does |
|---|---|
| `jsonpath=...livenessProbe` | Shows the stored probe. The API server adds defaults we didn't write: `successThreshold: 1`, `scheme: HTTP` |
| `jsonpath=...lifecycle` | Shows the preStop sleep as stored |

### Part 2: probe events
```powershell
$pod = kubectl get pods -l app.kubernetes.io/name=orders -o jsonpath='{.items[0].metadata.name}'
kubectl events --for pod/$pod
kubectl events --types=Warning
```
| Command | What it does |
|---|---|
| `kubectl events --for pod/<name>` | Events for one Pod: Scheduled, Pulled, Created, Started (and `Killing` on delete) |
| `--types=Warning` | Only warnings, such as `Unhealthy` (probe failed) or `BackOff` |

Who does what: the **kubelet** on the Pod's node runs all probes and the preStop hook,
and writes the `Unhealthy` and `Killing` events. The **EndpointSlice controller** removes
not-ready Pods from the Service.

## Break it

### 1. Readiness fails: no traffic, no restart, rollout stops
```powershell
kubectl patch deployment orders --type=json -p '[{"op":"replace","path":"/spec/template/spec/containers/0/readinessProbe/httpGet/path","value":"/nope"}]'
kubectl get pods -w
```
| Command | What it does |
|---|---|
| `kubectl patch --type=json -p '[...]'` | Changes one field in place (JSON Patch). Here it sets the readiness path to `/nope` (404) |
| `kubectl get pods -w` | Watches Pods live (Ctrl+C to stop) |

Expect: one new Pod at `0/1 Running`, never Ready and never restarted. The rollout stops
there (`maxUnavailable` keeps the old Pods), and the old Pods keep serving. `kubectl events
--types=Warning` shows `Readiness probe failed: HTTP probe failed with statuscode: 404`.

Fix: `kubectl apply -f stages/04-production-ready-pods/manifests/` (files are the truth).

### 2. Liveness fails: restart loop
```powershell
kubectl patch deployment orders --type=json -p '[{"op":"replace","path":"/spec/template/spec/containers/0/livenessProbe/httpGet/path","value":"/nope"}]'
kubectl get pods -w
```
Expect: the startupProbe (still `/livez`) and readiness pass, so the new Pods look healthy
and the rollout **completes**, replacing all old Pods. Then liveness fails 3 times (about 30s),
the kubelet restarts each container, and `RESTARTS` keeps going up, ending in `CrashLoopBackOff`
on every Pod. Unlike Break it 1, this takes the whole app down.
Events show `Liveness probe failed` and `Container orders failed liveness probe, will be restarted`.

Fix: `kubectl apply -f stages/04-production-ready-pods/manifests/`.

Lesson: a wrong liveness probe causes restart loops. That's why it is kept loose and never
checks dependencies.

## Production notes
| Item | In this stage | Production equivalent |
|---|---|---|
| Graceful shutdown | `close-with-grace`, 10s timeout, below the 30s grace period | Same. Keep the app timeout below `terminationGracePeriodSeconds` |
| Health endpoints | `/livez` (no dependencies), `/readyz` (dependencies from Stage 6) | Same. Internal port or path, never exposed by Ingress |
| Probe log noise | Health routes log only warnings | Same, or filter in the log pipeline |
| Probes | startup + readiness + liveness over HTTP | Same. Tune timings from real start and response times |
| Endpoint removal delay | `preStop` sleep 5s | Same. Some teams use 10-15s on large clusters with slow endpoint propagation |
| Shutdown budget | 5s + 10s < 30s grace period | Same rule: preStop + app timeout < `terminationGracePeriodSeconds` |
| Zero-downtime check | Manual request loop during a rollout | Load test or synthetic checks in CI/CD (Stage 13) |

## What I learned
(You fill this in, in your own words.)
