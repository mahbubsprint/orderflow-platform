# Stage 3: Namespaces and configuration

## Goal
Give the app its own namespace, move settings out of the code into a ConfigMap,
use standard labels, and validate config at startup.

## Why
- `PORT` is hardcoded in `deployment.yaml`, and everything lives in `default`.
- Real apps need different settings per environment (dev, prod) and teams kept
  apart from each other.
- **Secrets are not in this stage.** The first real secret is the database
  password (Stage 6). Keycloak + JWT moved to Stage 6c so it is built once,
  production-style (Postgres, HTTPS, PKCE login). The JWT/Keycloak notes below
  stay as study notes until then.

## Concepts

### Namespaces
A **named area** inside the cluster that groups related things, like folders.
```
Cluster orderflow
├── namespace default       ← where everything went so far
├── namespace kube-system   ← Kubernetes' own parts (CoreDNS, kube-proxy)
└── namespace orderflow     ← our app lives here from Stage 3
      ├── Deployment orders
      └── Service orders
```
Restaurant view: separate dining rooms. Table 5 in room A is not table 5 in room B.

| Reason | Example |
|---|---|
| Organize | All Orderflow parts in one place |
| Same name twice | `orders` in `orderflow` and `orders` in `test`, no clash |
| Limits per area | CPU/memory caps per namespace (ResourceQuota) |
| Access per area | A team can manage only its namespace (RBAC, Stage 10) |
| Easy cleanup | Deleting a namespace deletes everything inside |

- Not namespaced: nodes and namespaces themselves (cluster-wide).
- DNS: same namespace `orders`; other namespace `orders.orderflow`; full
  `orders.orderflow.svc.cluster.local`.
- `-n orderflow` (or `--namespace`) tells kubectl which namespace to use.
  Without it, kubectl uses the context's default namespace.

**Which namespace is kubectl using right now?**
```powershell
kubectl config get-contexts
kubectl config view --minify -o jsonpath="{..namespace}"
kubectl get namespaces
```
| Command | What it does |
|---|---|
| `kubectl config get-contexts` | Lists contexts. `*` = current; NAMESPACE column = its default namespace. Empty = `default` |
| `kubectl config view --minify -o jsonpath="{..namespace}"` | Prints only the current context's namespace. Nothing printed = `default` |
| `kubectl get namespaces` | Lists all namespaces in the cluster |

Real result: NAMESPACE column empty, jsonpath printed nothing → `default`.
Namespaces that exist in a new kind cluster:

| Namespace | What's in it |
|---|---|
| `default` | Where things go if you don't pick a namespace (our app until Stage 3) |
| `kube-system` | Kubernetes' own parts: API server, etcd, scheduler, CoreDNS, kube-proxy |
| `kube-node-lease` | Node heartbeats: each node renews a "lease" every few seconds to say "I'm alive" (what turned a node NotReady in Stage 0) |
| `kube-public` | Readable by everyone, even without login. Basic cluster info. Rarely used |
| `local-path-storage` | kind's storage helper; used for disks in Stage 6 |

Change the default (so you don't type `-n` every time):
```powershell
kubectl config set-context --current --namespace=orderflow
```
| Command | What it does |
|---|---|
| `kubectl config set-context --current --namespace=orderflow` | Sets `orderflow` as the default namespace for the current context. Only changes your kubeconfig file, not the cluster |

## Steps
1. [Platform] Create the `orderflow` namespace and move the app into it.

   `manifests/namespace.yaml`:
   ```yaml
   apiVersion: v1
   kind: Namespace
   metadata:
     name: orderflow
     labels:
       project: orderflow
   ```
   | Line | Meaning |
   |---|---|
   | `apiVersion: v1` | Namespaces are in the core API group |
   | `kind: Namespace` | Type of object |
   | `metadata.name: orderflow` | Namespace name, used in `-n orderflow` and in DNS |
   | `labels.project: orderflow` | Tag for searching. Our rule: always set labels |

   `manifests/deployment.yaml` and `manifests/service.yaml` are copies of Stage 2's
   files (see Stage 2 for every line) with one new line under `metadata`:
   ```yaml
   metadata:
     name: orders
     namespace: orderflow   # NEW: create this object in the orderflow namespace
   ```
   | Line | Meaning |
   |---|---|
   | `namespace: orderflow` | Puts the object in `orderflow`. Without it, it goes to the namespace kubectl uses (`default`) |

   **Part 1: Create the namespace and the app inside it**
   ```powershell
   kubectl config current-context
   kubectl apply -f stages/03-namespaces-config/manifests/namespace.yaml
   kubectl apply -f stages/03-namespaces-config/manifests/deployment.yaml
   kubectl apply -f stages/03-namespaces-config/manifests/service.yaml
   kubectl get all -n orderflow
   ```
   | Command | What it does |
   |---|---|
   | `kubectl config current-context` | Safety check. Must print `kind-orderflow` |
   | `kubectl apply -f namespace.yaml` | Creates the namespace. Expect `namespace/orderflow created`. Must come first: objects can't go into a namespace that doesn't exist |
   | `kubectl apply -f deployment.yaml` | Creates the Deployment in `orderflow`. Expect `deployment.apps/orders created` |
   | `kubectl apply -f service.yaml` | Creates the Service in `orderflow`. Expect `service/orders created` |
   | `kubectl get all -n orderflow` | Lists the main objects in `orderflow`: 3 Pods, the Service, Deployment, ReplicaSet. `-n` = namespace |

   Real result: 3 Pods, Service, Deployment and ReplicaSet in `orderflow`.
   - **Same ReplicaSet ID `7dbfbf88d9` as Stage 2**: the ID is a hash of the Pod
     template, which is identical. The namespace is outside the template.
   - **New Service IP** (`10.96.16.209`, was `10.96.216.162`): a new Service object
     gets a new IP. A Service IP is stable only while that Service exists. That is
     why apps call the DNS name, never the IP.

   **Part 2: Remove the old copy from `default`**
   ```powershell
   kubectl get all
   kubectl delete -f stages/02-deployment-service/manifests/service.yaml
   kubectl delete -f stages/02-deployment-service/manifests/deployment.yaml
   kubectl get all
   ```
   | Command | What it does |
   |---|---|
   | `kubectl get all` (1st) | No `-n`, so it shows `default`: the old Stage 2 app (same names, different namespace, no clash) |
   | `kubectl delete -f <stage 2 service.yaml>` | Deletes the objects described in that file from `default`. Expect `service "orders" deleted` |
   | `kubectl delete -f <stage 2 deployment.yaml>` | Deletes the old Deployment; its ReplicaSets and Pods go with it |
   | `kubectl get all` (2nd) | Only `service/kubernetes` is left in `default` (the API server's own Service, always there) |

   What you will notice:
   - **Deleting the Deployment removes everything under it**: all its ReplicaSets
     (all 3 versions) and Pods. This is a **cascade delete**. Each ReplicaSet
     records "my owner is Deployment orders" (`ownerReferences`); when the owner
     goes, Kubernetes' garbage collector deletes what it owned.
   - **Deleting the Service leaves Pods running.** A Service does not own Pods; it
     only points at them.
   - **Pods show `Terminating` for a while.** Kubernetes sends the app a stop
     signal (SIGTERM), waits up to 30s, then force-kills it (SIGKILL). Our app
     does not handle SIGTERM yet, so it waits the full 30s. Fixed in Stage 4
     (graceful shutdown).

   **Why does `kubectl get all` show only `service/kubernetes`?**
   Without `-n`, kubectl looks at the context's default namespace, still `default`
   until Part 3.
   ```
   kubectl get all              → namespace default   → only service/kubernetes
   kubectl get all -n orderflow → namespace orderflow → our app
   ```
   - `service/kubernetes` is the API server's own Service, created automatically.
     Pods reach the API server through it (`10.96.0.1:443`). Never delete it.
   - `get all` is not really "all". It shows common types (Pods, Services,
     Deployments, ReplicaSets, StatefulSets, Jobs) and skips ConfigMaps, Secrets,
     namespaces and more. Ask for those directly: `kubectl get configmaps`.

   **Part 3: Make `orderflow` your default namespace**
   ```powershell
   kubectl config set-context --current --namespace=orderflow
   kubectl config get-contexts
   kubectl get pods
   ```
   | Command | What it does |
   |---|---|
   | `kubectl config set-context --current --namespace=orderflow` | kubectl now uses `orderflow` when you give no `-n` |
   | `kubectl config get-contexts` | NAMESPACE column now shows `orderflow` |
   | `kubectl get pods` | No `-n` needed: shows the 3 `orders` Pods in `orderflow` |

2. [Dev] The app reads its settings from the environment (version 1.2.0).

   The same image should run with different settings in dev and prod, without
   rebuilding. Settings move out of the code into environment variables; a
   ConfigMap fills them in step 3.
   ```
   Before:  code decides "max qty"              → change = rebuild image
   After:   code reads MAX_ORDER_QTY from env   → change = edit ConfigMap, restart
   ```
   This is the **12-factor app** rule: config lives in the environment, not the code.

   | Setting | Default | What it controls |
   |---|---|---|
   | `PORT` | `3000` | Port the app listens on |
   | `LOG_LEVEL` | `info` | How much the app logs: `debug` (a lot), `info`, `warn`, `error` (little) |
   | `MAX_ORDER_QTY` | `10` | Business rule: an order with `qty` above this gets a 400 error |

   | Change in `server.js` | Why |
   |---|---|
   | `process.env.X ?? default` | Read the variable; use a safe default if missing |
   | Check, then `process.exit(1)` | **Fail fast**: a bad setting stops the app at startup with a clear message, instead of misbehaving later |
   | `app.log.info({ config }, ...)` | Logs settings at startup, so `kubectl logs` shows what the Pod uses. Never log secrets |
   | `maximum: config.maxOrderQty` | Fastify rejects bigger orders automatically |

   ```powershell
   cd C:\project\kubernetes\practice-project\app\orders
   docker build -t orders:1.2.0 .
   kind load docker-image orders:1.2.0 --name orderflow
   cd C:\project\kubernetes\practice-project
   ```
   | Command | What it does |
   |---|---|
   | `docker build -t orders:1.2.0 .` | Builds version 1.2.0 with the new settings code |
   | `kind load docker-image orders:1.2.0 --name orderflow` | Copies it to every node (new tag = must load again) |
   | `cd ...\practice-project` | Back to the project root for the next steps |

   **Where does "1.2.0" come from?** We choose it. It lives in 2 places, kept in
   sync by hand:

   | Place | Set by | Purpose |
   |---|---|---|
   | `package.json` → `"version"` | Edited in the code change | The app's own version |
   | Image tag `orders:1.2.0` | Typed in `docker build -t` | Which image the Deployment runs |

   Docker does not read `package.json`; the tag is whatever you type.

   Semantic Versioning (SemVer) `MAJOR.MINOR.PATCH`:

   | Part | Increase when | Example |
   |---|---|---|
   | MAJOR | Breaking change: old clients stop working | 1.x → 2.0.0 (remove an endpoint) |
   | MINOR | New feature, backward compatible | 1.1.0 → 1.2.0 (new settings) |
   | PATCH | Bug fix only | 1.2.0 → 1.2.1 |

   History: 1.0.0 first version · 1.1.0 Pod name · 1.2.0 settings from environment.
   Real world: CI sets the version (from a git tag like `v1.2.0` or `package.json`)
   and builds the image. No human types it (Stage 13).

3. [Platform] Create the ConfigMap and use it in the Deployment.

   A **ConfigMap** holds settings as key-value pairs, stored apart from the
   Deployment. The Pod reads them as environment variables.
   ```
   ConfigMap "orders-config"          Deployment "orders"
     LOG_LEVEL=info         ──────►    Pod: env LOG_LEVEL=info
     MAX_ORDER_QTY=5        envFrom         env MAX_ORDER_QTY=5
   ```
   Restaurant view: the house rules sheet pinned in each kitchen ("max 5 plates
   per order"). Change the sheet, not the chef.

   - One image everywhere: dev and prod use different ConfigMaps, same image.
   - Change settings without rebuilding.
   - Different owners: ops can change settings without touching code.

   New file `manifests/configmap.yaml`:
   ```yaml
   apiVersion: v1
   kind: ConfigMap
   metadata:
     name: orders-config
     namespace: orderflow
     labels:
       app: orders
   data:
     LOG_LEVEL: "info"
     MAX_ORDER_QTY: "5"
   ```
   | Line | Meaning |
   |---|---|
   | `apiVersion: v1` | ConfigMaps are in the core API group |
   | `kind: ConfigMap` | Type of object |
   | `metadata.name: orders-config` | Name the Deployment uses to find it |
   | `metadata.namespace: orderflow` | Must be in the same namespace as the Pods using it |
   | `labels.app: orders` | Tag for searching |
   | `data` | The settings, as key-value pairs. Only what differs per environment |
   | `LOG_LEVEL: "info"` | Normal amount of logging. Values are always text |
   | `MAX_ORDER_QTY: "5"` | Set to 5 (code default is 10) so you can see the ConfigMap win. Numbers need quotes |

   No `PORT`: it is the same in every environment, so the app keeps its built-in 3000.

   Changed in `manifests/deployment.yaml`:
   ```yaml
             image: orders:1.2.0          # was 1.1.0
             ports:
               - name: http               # NEW: port has a name
                 containerPort: 3000
             envFrom:                     # replaces the old "env: PORT" block
               - configMapRef:
                   name: orders-config
   ```
   | Line | Meaning |
   |---|---|
   | `image: orders:1.2.0` | New version that reads the settings |
   | `ports.name: http` | Gives the port a name the Service can point to |
   | `containerPort: 3000` | The only place in Kubernetes YAML with the number |
   | `envFrom` | Loads every key of the source as an environment variable |
   | `configMapRef.name: orders-config` | The ConfigMap to load from |

   Changed in `manifests/service.yaml`:
   ```yaml
         targetPort: http   # was 3000
   ```
   | Line | Meaning |
   |---|---|
   | `targetPort: http` | Send traffic to the container port named `http`. If the number changes, only `containerPort` is edited |

   **Why does the Service use port 80 but the container 3000?** Two doors on two objects:
   ```
   caller ──► Service orders : 80  ──────────────►  Pod : 3000 (app listens here)
              └ port (front door)    targetPort      └ containerPort
                                     (named "http")
   ```
   | Field | File | Who uses it | Value |
   |---|---|---|---|
   | `port: 80` | service.yaml | Callers (`http://orders`) | 80 |
   | `targetPort: http` | service.yaml | Service: where to forward in the Pod | follows the name → 3000 |
   | `containerPort: 3000` | deployment.yaml | The app's real port | 3000 |

   - 80 is the standard HTTP port: callers write `http://orders/healthz` with no `:3000`.
   - Callers don't need internal details. If the app moves to 8080, only
     `containerPort` changes; callers still use `orders:80`.
   - Why not run the app on 80? On Linux, ports below 1024 need root. Our
     container runs as non-root `node`, so it uses 3000; the Service translates.
   - Restaurant view: guests use the front door (80); the waiter carries orders
     to the kitchen door (3000), which guests never see.

   | Way to load | Use when |
   |---|---|
   | `envFrom` + `configMapRef` | Load all keys. Simple; used here |
   | `env` + `valueFrom.configMapKeyRef` | Pick one key, or rename it |

   **Why is the port still fixed (3000) in several files?**

   `3000` appears in 5 places, and they must all agree:

   | File | Line | Who uses it |
   |---|---|---|
   | `server.js` | `PORT ?? 3000` | App: port it listens on (default) |
   | `configmap.yaml` | `PORT: "3000"` | App: overrides the default |
   | `Dockerfile` | `EXPOSE 3000` | Documentation only |
   | `deployment.yaml` | `containerPort: 3000` | Mostly documentation; gives the port a name |
   | `service.yaml` | `targetPort: 3000` | Real: where the Service sends traffic |

   Change `PORT` to 4000 in the ConfigMap only, and the app listens on 4000 while
   the Service still sends to 3000: every request fails.

   **Can't dev and test just use different ports?** On your PC, yes: one machine,
   one IP (`localhost`), so two apps can't share a port. In Kubernetes every Pod
   has its own IP, so every Pod can use 3000 with no clash:
   ```
   dev   Pod  10.244.1.5:3000  ┐
   test  Pod  10.244.2.8:3000  ├─ same port, different IPs → no clash
   prod  Pod  10.244.1.9:3000  ┘
   ```
   Restaurant view: every kitchen has a "door 3" for deliveries; different
   buildings, never confused. Environments are kept apart by **namespace or
   cluster** (`orders.dev`, `orders.test`), not by port.

   So the port is a contract between container and Kubernetes, not an environment
   setting. A ConfigMap holds what really differs per environment:

   | Setting | dev | prod |
   |---|---|---|
   | `LOG_LEVEL` | `debug` | `info` |
   | `MAX_ORDER_QTY` | `100` | `10` |
   | DB address (Stage 6) | `postgres.dev` | `postgres.prod` |

   **Part 1: Create the ConfigMap and roll out 1.2.0**
   ```powershell
   kubectl apply -f stages/03-namespaces-config/manifests/configmap.yaml
   kubectl get configmap orders-config -o yaml
   kubectl apply -f stages/03-namespaces-config/manifests/deployment.yaml
   kubectl rollout status deployment orders
   kubectl apply -f stages/03-namespaces-config/manifests/service.yaml
   ```
   | Command | What it does |
   |---|---|
   | `kubectl apply -f configmap.yaml` | Creates the ConfigMap. Must exist before Pods that use it. Expect `configmap/orders-config created` |
   | `kubectl get configmap orders-config -o yaml` | Shows it as stored in the cluster: the `data` keys plus extra metadata |
   | `kubectl apply -f deployment.yaml` | Rolls out 1.2.0 with `envFrom` and the named port. Expect `deployment.apps/orders configured` |
   | `kubectl rollout status deployment orders` | Waits until `successfully rolled out` |
   | `kubectl apply -f service.yaml` | Updates the Service to `targetPort: http`. Expect `service/orders configured` |

   **Part 2: Check the Pod got the settings**
   ```powershell
   kubectl get pods
   kubectl exec deploy/orders -- env
   kubectl logs deploy/orders | Select-String config
   ```
   | Command | What it does |
   |---|---|
   | `kubectl get pods` | 3 new Pods (new ReplicaSet ID for 1.2.0) |
   | `kubectl exec deploy/orders -- env` | Prints the environment inside one Pod. `deploy/orders` = "any Pod of this Deployment". Expect `MAX_ORDER_QTY=5`, `LOG_LEVEL=info` (no `PORT`) |
   | `kubectl logs deploy/orders \| Select-String config` | The startup line: `"config":{"port":3000,"logLevel":"info","maxOrderQty":5}` |

   **Part 3: Test the business rule**
   ```powershell
   kubectl port-forward service/orders 8080:80
   ```
   In a 2nd terminal:
   ```powershell
   Invoke-RestMethod -Method Post -Uri http://localhost:8080/orders -ContentType application/json -Body '{"item":"book","qty":5}'
   Invoke-RestMethod -Method Post -Uri http://localhost:8080/orders -ContentType application/json -Body '{"item":"book","qty":6}'
   ```
   | Command | What it does |
   |---|---|
   | `kubectl port-forward service/orders 8080:80` | Tunnel to the Service. Stop with Ctrl+C when done |
   | POST with `qty: 5` | Allowed (= limit). Returns the order |
   | POST with `qty: 6` | Rejected: 400 `body/qty must be <= 5`. The ConfigMap value won over the code default (10) |

   Real result: `"message": "body/qty must be <= 5"` (`<` is `<`
   escaped in JSON). Pods run `orders:1.2.0`; env has `LOG_LEVEL=info`,
   `MAX_ORDER_QTY=5`; the EndpointSlice shows port `3000`, so `targetPort: http`
   resolved through the name.

4. [Platform] Standard labels on every object, changed with no downtime.

   **The problem:** our objects had one label we invented: `app: orders`. It says
   nothing about version, role or system, and no tool understands it.

   **The purpose:** put the standard label names that Kubernetes defines
   (`app.kubernetes.io/*`) on every object, so any person or tool can find and
   understand them.

   **If we don't:**
   - Tools (Headlamp, Helm, Argo CD, Prometheus) can't group the app. Dashboards
     show loose Pods instead of "the orders API".
   - To know which version a Pod runs, you must read its image name.
   - Each team invents its own names (`app`, `application`, `svc`), so one query
     can't find everything.
   - Adding them later forces a risky selector change (exactly what this step had
     to do).

   **After this step:**
   - One query (`-l app.kubernetes.io/part-of=orderflow`) lists the whole system.
   - A version column shows exactly what runs where.
   - The selector uses 2 labels that never change, so it never needs touching again.
   - Helm, Argo CD and Prometheus recognise the app automatically.

   **Restaurant:** before, every dish had a scribbled note "orders". Now every dish
   carries the standard ticket: dish, table, recipe version, station, restaurant.
   Anyone in the kitchen reads it the same way.

   The label set used on every app object:
   ```yaml
   labels:
     app.kubernetes.io/name: orders
     app.kubernetes.io/instance: orders
     app.kubernetes.io/version: "1.2.0"
     app.kubernetes.io/component: api
     app.kubernetes.io/part-of: orderflow
     app.kubernetes.io/managed-by: kubectl
   ```
   | Line | Meaning |
   |---|---|
   | `name: orders` | What the app is |
   | `instance: orders` | This installed copy. Two installs of the same app (e.g. `orders-eu`, `orders-us`) differ here. Helm sets it to the release name (Stage 11) |
   | `version: "1.2.0"` | The running app version. Quoted so YAML keeps it as text |
   | `component: api` | Its role in the system (api, database, cache, worker) |
   | `part-of: orderflow` | The bigger system it belongs to |
   | `managed-by: kubectl` | The tool that manages it. Becomes `Helm` in Stage 11 |

   **Selector rule:** selectors use only `name` + `instance`.
   - A Deployment's `spec.selector` is **immutable**: it can't change after creation.
   - Labels that change (`version`) in a selector would break every release.
   - Pod template labels carry all 6 and must include the selector labels.
     `version` on the Pod shows which version each Pod runs.
   - Kubernetes adds `pod-template-hash` itself; never set it.

   `namespace.yaml`:
   ```yaml
   apiVersion: v1
   kind: Namespace
   metadata:
     name: orderflow
     # Shared space, not an app: no version, component or instance
     labels:
       app.kubernetes.io/name: orderflow
       app.kubernetes.io/part-of: orderflow
       app.kubernetes.io/managed-by: kubectl
   ```
   | Line | Meaning |
   |---|---|
   | `name: orderflow` | The namespace is named after the system |
   | `part-of`, `managed-by` | Same meaning as above |
   | no `version`, `component`, `instance` | A namespace is shared space for many apps, not one app. Replaces the old `project: orderflow` |

   `configmap.yaml`: `app: orders` replaced by the 6 labels. `data` unchanged.

   `deployment.yaml`:
   ```yaml
   apiVersion: apps/v1
   kind: Deployment
   metadata:
     name: orders
     namespace: orderflow
     labels:
       app.kubernetes.io/name: orders
       app.kubernetes.io/instance: orders
       app.kubernetes.io/version: "1.2.0"
       app.kubernetes.io/component: api
       app.kubernetes.io/part-of: orderflow
       app.kubernetes.io/managed-by: kubectl
   spec:
     replicas: 3
     # Immutable after creation: only labels that never change
     selector:
       matchLabels:
         app.kubernetes.io/name: orders
         app.kubernetes.io/instance: orders
     template:
       metadata:
         # Must include the selector labels
         labels:
           app.kubernetes.io/name: orders
           app.kubernetes.io/instance: orders
           app.kubernetes.io/version: "1.2.0"
           app.kubernetes.io/component: api
           app.kubernetes.io/part-of: orderflow
           app.kubernetes.io/managed-by: kubectl
       spec:
         containers:
           - name: orders
             # Keep the tag equal to the version label (Helm makes this one value in Stage 11)
             image: orders:1.2.0
             imagePullPolicy: IfNotPresent
             ports:
               # Named port: the Service targets "http", so the number lives only here
               - name: http
                 containerPort: 3000
             # Load every key of the ConfigMap as an environment variable
             envFrom:
               - configMapRef:
                   name: orders-config
   ```
   | Line | Meaning |
   |---|---|
   | `metadata.labels` | Labels on the Deployment object itself (for queries and tools) |
   | `selector.matchLabels` | Which Pods this Deployment owns. Only the 2 stable labels |
   | `template.metadata.labels` | Stamped on every Pod. All 6, including the 2 selector labels |
   | `image: orders:1.2.0` comment | The version is now typed twice (label + tag). Known gap, closed by Helm (Stage 11) and CI (Stage 13) |
   | rest | Unchanged from step 3 |

   `service.yaml`:
   ```yaml
   apiVersion: v1
   kind: Service
   metadata:
     name: orders
     namespace: orderflow
     labels:
       app.kubernetes.io/name: orders
       app.kubernetes.io/instance: orders
       app.kubernetes.io/version: "1.2.0"
       app.kubernetes.io/component: api
       app.kubernetes.io/part-of: orderflow
       app.kubernetes.io/managed-by: kubectl
   spec:
     type: ClusterIP
     # Same stable labels as the Deployment selector
     selector:
       app.kubernetes.io/name: orders
       app.kubernetes.io/instance: orders
     ports:
       - name: http
         port: 80
         targetPort: http  # the container port named "http" in the Deployment
         protocol: TCP
   ```
   | Line | Meaning |
   |---|---|
   | `metadata.labels` | The 6 labels on the Service object |
   | `spec.selector` | Which Pods get traffic. Same 2 stable labels as the Deployment. A Service selector *can* change, but keeping both equal avoids mistakes |

   **The problem:** the selector can't change in place, so the Deployment must be
   recreated. A plain `kubectl delete deployment` deletes its ReplicaSet and Pods
   too: outage. The real-world fix is **`--cascade=orphan`**: delete only the
   owner, and leave its children running.
   ```
   Before      Deployment ──owns──► ReplicaSet (old) ──► 3 old Pods ◄── Service (app=orders)
   Orphan                          ReplicaSet (old) ──► 3 old Pods ◄── Service
   New deploy  Deployment (new) ──► ReplicaSet (new) ──► 3 new Pods
   Switch      Service selector → new labels: traffic moves to the new Pods
   Clean up    delete old ReplicaSet → old Pods go
   ```

   **In plain words (restaurant):** the manager (Deployment) has the wrong name
   badge, and badges can't be edited, so the manager must be replaced. A normal
   exit sends the whole kitchen home with them (outage). `--cascade=orphan` = the
   manager leaves alone; the cooks (Pods) keep cooking. A new manager arrives with
   new cooks, the waiter (Service) starts sending orders to the new cooks, then the
   old cooks go home.

   | Option | What happens | Result |
   |---|---|---|
   | Plain delete | Deployment, ReplicaSet, Pods all deleted | Outage until new Pods start |
   | `--cascade=orphan` | Only the Deployment is deleted; ReplicaSet and Pods keep running | Users still served |

   | Part | Action | Who serves users |
   |---|---|---|
   | 3 | Delete the Deployment only | Old Pods |
   | 4 | Create the new Deployment | Old Pods (6 Pods running) |
   | 5 | Point the Service at the new labels | New Pods |
   | 6 | Delete the old ReplicaSet | New Pods only |

   **Part 1: Labels on the Namespace and ConfigMap**
   ```powershell
   kubectl config current-context
   kubectl apply -f stages/03-namespaces-config/manifests/namespace.yaml
   kubectl apply -f stages/03-namespaces-config/manifests/configmap.yaml
   kubectl get namespace orderflow --show-labels
   kubectl get configmap orders-config --show-labels
   ```
   | Command | What it does |
   |---|---|
   | `kubectl config current-context` | Safety check. Must print `kind-orderflow` |
   | `kubectl apply -f namespace.yaml` | Updates the namespace labels. Expect `namespace/orderflow configured`. `project: orderflow` is removed because `apply` deletes fields you removed from the file |
   | `kubectl apply -f configmap.yaml` | Updates the ConfigMap labels. Expect `configmap/orders-config configured`. Pods are not restarted: labels are not settings |
   | `kubectl get namespace orderflow --show-labels` | `--show-labels` adds a LABELS column. Expect the 3 new labels plus `kubernetes.io/metadata.name=orderflow`, which Kubernetes adds to every namespace |
   | `kubectl get configmap orders-config --show-labels` | Expect the 6 labels |

   Real result: both `configured`. The namespace shows the 3 new labels plus
   `kubernetes.io/metadata.name=orderflow`; `project=orderflow` is gone. The
   ConfigMap shows the 6 labels. Labels are listed alphabetically, not in file order.

   **Part 2: See the immutable selector error**
   ```powershell
   kubectl apply -f stages/03-namespaces-config/manifests/deployment.yaml
   ```
   | Command | What it does |
   |---|---|
   | `kubectl apply -f deployment.yaml` | Tries to change the selector. Expect `The Deployment "orders" is invalid: spec.selector: ... field is immutable`. The API server rejects the whole object, so nothing changed |

   Real result:
   ```
   The Deployment "orders" is invalid: spec.selector: Invalid value:
   {"matchLabels":{"app.kubernetes.io/instance":"orders","app.kubernetes.io/name":"orders"}}: field is immutable
   ```
   The API server validates every change before saving it to etcd. The
   Deployment, its ReplicaSet and Pods are untouched; the app kept serving.

   **Part 3: Delete only the Deployment, keep its Pods running**
   ```powershell
   kubectl get replicaset
   kubectl get replicaset orders-6f5f46b4f5 -o jsonpath='{.metadata.ownerReferences}'
   kubectl delete deployment orders --cascade=orphan
   kubectl get deployment,replicaset,pods
   kubectl get replicaset orders-6f5f46b4f5 -o jsonpath='{.metadata.ownerReferences}'
   kubectl get endpointslices -l kubernetes.io/service-name=orders
   ```
   | Command | What it does |
   |---|---|
   | `kubectl get replicaset` | Note the old ReplicaSet name (`orders-6f5f46b4f5`). You delete it in Part 6 |
   | `kubectl get replicaset <name> -o jsonpath='{.metadata.ownerReferences}'` | `-o jsonpath` prints one field of the object. `ownerReferences` = "who owns me". Before: `kind: Deployment, name: orders, controller: true` |
   | `kubectl delete deployment orders` | Deletes the Deployment object |
   | `--cascade=orphan` | Delete only the owner. Its ReplicaSet loses its `ownerReferences` and keeps running its 3 Pods. Other values: `background` (default: delete owner, then children in the background), `foreground` (delete children first, then owner) |
   | `kubectl get deployment,replicaset,pods` | Comma = several types in one call. Expect: no Deployment, the old ReplicaSet `3/3`, 3 Pods `Running` |
   | Same jsonpath again | After: empty. The owner link was removed, so the garbage collector won't delete the ReplicaSet. It keeps running its Pods on its own |
   | `kubectl get endpointslices -l kubernetes.io/service-name=orders` | `-l` = filter by label. Kubernetes labels each EndpointSlice with its Service name. Expect 3 endpoints: the Service still serves the old Pods |

   Real result:
   - Before: `[{"kind":"Deployment","name":"orders","controller":true,"blockOwnerDeletion":true,...}]`.
     After the delete: empty.
   - No Deployment; ReplicaSet `orders-6f5f46b4f5` still `3/3`; the same 3 Pods
     `Running` (same names, same age).
   - EndpointSlice still lists 3 IPs on port `3000`: users never noticed.
   - A second ReplicaSet `orders-7dbfbf88d9` with `0` Pods: the old 1.1.0
     revision. A Deployment keeps old ReplicaSets at 0 so `rollout undo` can go
     back (`revisionHistoryLimit`, default 10). It was orphaned too.
   - **Cost:** the new Deployment starts at revision 1. Rollback to versions
     before this change is no longer possible. Another reason to get labels
     right on day one.

   **Part 4: Create the new Deployment**
   ```powershell
   kubectl apply -f stages/03-namespaces-config/manifests/deployment.yaml
   kubectl rollout status deployment orders
   kubectl get pods -L app,app.kubernetes.io/version
   ```
   | Command | What it does |
   |---|---|
   | `kubectl apply -f deployment.yaml` | Expect `deployment.apps/orders created`. It does **not** adopt the old ReplicaSet: the old Pods lack `app.kubernetes.io/name` and `instance`, so its selector doesn't match them |
   | `kubectl rollout status deployment orders` | Waits until the 3 new Pods are ready |
   | `kubectl get pods -L app,app.kubernetes.io/version` | `-L` = show these labels as columns. Expect 6 Pods: 3 old (`APP=orders`, no version) and 3 new (no `app`, `VERSION=1.2.0`) |

   Real result: `deployment.apps/orders created`, rolled out. New ReplicaSet
   `orders-69b7f96b75` (new hash: the Pod template labels changed) beside the 2
   old ones. 6 Pods `Running`: 3 new with `VERSION=1.2.0`, 3 old with `APP=orders`.
   Users still reach only the old Pods: the Service still selects `app=orders`.

   **Part 5: Move traffic to the new Pods**
   ```powershell
   kubectl get pods -o wide
   kubectl apply -f stages/03-namespaces-config/manifests/service.yaml
   kubectl get endpointslices -l kubernetes.io/service-name=orders
   ```
   | Command | What it does |
   |---|---|
   | `kubectl get pods -o wide` | `-o wide` adds each Pod's IP and node. Note which IPs are new Pods (`orders-69b7f96b75-...`) |
   | `kubectl apply -f service.yaml` | Changes the Service selector. Expect `service/orders configured`. The EndpointSlice controller swaps the endpoints to the new Pods within a second |
   | `kubectl get endpointslices -l kubernetes.io/service-name=orders` | Expect 3 IPs, now the **new** Pods' IPs |

   Real result: before, endpoints were the old Pods (`10.244.1.2`, `10.244.2.2`,
   `10.244.2.3`). After `service/orders configured`: `10.244.1.4`, `10.244.2.4`,
   `10.244.1.3`, exactly the 3 new Pods. Same EndpointSlice `orders-v2x5g` (age
   38d): the controller updated its list in place. Service IP and DNS name never
   changed, so callers noticed nothing.

   **Part 6: Remove the old ReplicaSets and their Pods**
   ```powershell
   kubectl delete replicaset orders-6f5f46b4f5 orders-7dbfbf88d9
   kubectl get replicaset,pods
   ```
   | Command | What it does |
   |---|---|
   | `kubectl delete replicaset orders-6f5f46b4f5 orders-7dbfbf88d9` | Deletes both orphaned ReplicaSets (several names in one call). Default cascade (`background`): the 3 old Pods get SIGTERM and are removed. Use the names from Part 3 |
   | `kubectl get replicaset,pods` | Expect 1 ReplicaSet (the new one) and 3 Pods. Old Pods may show `Terminating` for up to 30s: the app ignores SIGTERM, so Kubernetes waits the full grace period (fixed in Stage 4) |

   Real result: one ReplicaSet `orders-69b7f96b75` (3/3) and its 3 Pods. The old
   Pods are gone. The selector change is done with zero downtime: users were
   served by old Pods until Part 5, by new Pods after.

   **Part 7: Use the labels**
   ```powershell
   kubectl get all,configmap -l app.kubernetes.io/part-of=orderflow
   kubectl get pods -l app.kubernetes.io/name=orders -L app.kubernetes.io/version
   kubectl get pods -l 'app.kubernetes.io/version!=1.2.0'
   kubectl rollout history deployment orders
   ```
   | Command | What it does |
   |---|---|
   | `kubectl get all,configmap -l app.kubernetes.io/part-of=orderflow` | Everything in the system with one query. `all` doesn't include ConfigMaps, so we add them |
   | `kubectl get pods -l app.kubernetes.io/name=orders -L app.kubernetes.io/version` | The app's Pods with their version as a column. During a rolling update this shows old and new side by side |
   | `kubectl get pods -l 'app.kubernetes.io/version!=1.2.0'` | `!=` = "not equal". Finds Pods still on an old version. Expect `No resources found` |
   | `kubectl rollout history deployment orders` | Lists the Deployment's revisions. Expect only revision `1`: the old history went with the old Deployment |

   Real result:
   - One label query returned Pods, Service, Deployment, ReplicaSet and ConfigMap.
   - The **ReplicaSet** matched too: the Deployment controller copies the Pod
     template labels onto the ReplicaSet it creates, plus `pod-template-hash`.
   - All 3 Pods show `VERSION 1.2.0`; `version!=1.2.0` finds nothing.
   - `rollout history`: only revision `1`, `CHANGE-CAUSE <none>`. History before
     the selector change is gone.

5. [Dev] Check every setting against a schema at startup (version 1.2.1).

   This step has two parts: **checking the settings** (the code change) and
   **releasing the new version** (getting that code into the running Pods).

   ### 5a. Checking the settings

   **The problem:** settings come from outside (the ConfigMap), and anyone can type
   a mistake. Only `MAX_ORDER_QTY` was checked, by hand-written code. A typo in
   another setting (`LOG_LEVEL: "inf"`, `PORT: "abc"`) was not caught: the app
   crashed later with a confusing error, or ran with a wrong value.

   **The purpose:** one rulebook (a schema) lists every setting and what is
   allowed. The app checks all of them the moment it starts.

   **If we don't:**
   - Mistakes are found by customers, not when we deploy.
   - Every new setting needs another hand-written `if`, easy to forget.

   **After this step:**
   - A bad setting stops the Pod at startup with one clear line listing every
     mistake.
   - The rolling update stops there; the old Pods keep serving (see Break it).
   - A new setting = one line in the schema.

   **Restaurant:** before opening, the head chef (app) reads the manager's
   instruction sheet (ConfigMap). Before, the chef checked one line. Now the chef
   checks every line against a rulebook. If the sheet says "max order: abc", the
   kitchen does not open, and the chef writes down every mistake, instead of
   opening and serving wrong food.

   ### 5b. Releasing a new version

   **The problem:** changing `server.js` changes only the file on your PC. The
   running Pods still run the old image. And without a version number, nobody can
   tell which code a Pod runs.

   **The purpose:** give every change a unique version number and ship it as an
   image with that number as its tag.

   **If we don't** (e.g. reuse one tag like `latest`):
   - Nobody can tell what code is running.
   - Different nodes can hold different code under the same tag.
   - Rollback has nothing to go back to.

   **After this step:**
   - `kubectl get pods -L app.kubernetes.io/version` shows exactly what runs.
   - `kubectl rollout undo` can go back to 1.2.0 in seconds.

   **The release process, every time:**

   | # | Step | How | Restaurant |
   |---|---|---|---|
   | 1 | Change the code | Edit `server.js` | Write a new recipe |
   | 2 | Pick the version | SemVer: 1.2.0 → 1.2.1 (PATCH, API unchanged) | Number the recipe |
   | 3 | Set it in the package files | `npm version 1.2.1 --no-git-tag-version` | Write the number on the recipe |
   | 4 | Build the image | `docker build -t orders:1.2.1 .` | Print recipe cards |
   | 5 | Deliver it to the cluster | `kind load` (production: push to a registry) | Deliver the cards to the kitchen |
   | 6 | Update the manifests | `image:` + `version` labels → 1.2.1 | The manager's plan says "use card 1.2.1" |
   | 7 | Apply | `kubectl apply` → rolling update | The manager swaps cooks one by one |
   | 8 | Verify | `get pods -L version`, `logs` | Check the cooks hold the new card |

   Steps 3 to 7 are manual now. Helm (Stage 11) and CI (Stage 13) automate them.

   **Library for 5a: `env-schema`** (8.0.2, by the Fastify team). It uses JSON
   Schema through Ajv, the same validator Fastify uses for request bodies, so the app has
   one way to validate. It turns text into numbers, fills defaults, and limits
   values to an allowed list.

   **Part 1: Install the library**
   ```powershell
   cd app/orders
   npm install env-schema
   cd ../..
   ```
   | Command | What it does |
   |---|---|
   | `cd app/orders` | Into the app folder, where `package.json` lives |
   | `npm install env-schema` | Downloads it into `node_modules`, adds `"env-schema": "^8.0.2"` to `dependencies`, records the exact version in `package-lock.json`. The Docker build's `npm ci` installs exactly that locked version |
   | `cd ../..` | Back to the project root |

   `^8.0.2` = any 8.x.x from 8.0.2 up, never 9.0.0 (a major version may break the
   API). The lock file still pins one exact version, so every build is the same.

   **The code change** (top of `server.js`; the rest is unchanged):
   ```js
   import envSchema from "env-schema";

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
   ```
   | Line | Meaning |
   |---|---|
   | `import envSchema from "env-schema"` | Loads the library |
   | `type: "object"` | The environment is checked as one object of key/value pairs |
   | `additionalProperties: false` | Return only the 3 keys below. Without it, the result holds every env var on the machine, and logging `config` could leak them |
   | `PORT: integer, 1..65535, default 3000` | Must be a whole number in the valid port range. Text `"3000"` is converted to the number `3000` |
   | `LOG_LEVEL: enum [...]` | Only pino's 6 levels are allowed. A typo like `inf` is caught at startup |
   | `MAX_ORDER_QTY: integer, min 1, default 10` | Replaces the hand-written check from step 2 |
   | `envSchema({ schema })` | Reads `process.env`, converts types, fills defaults, validates. Throws on any problem |
   | `catch (err)` + `err.errors` | Ajv's list of every failed rule. `instancePath` is like `/PORT`; `.slice(1)` drops the `/` |
   | `console.error(JSON.stringify(...))` | One JSON line on stderr, like the rest of the logs, so log tools can parse it. The Fastify logger isn't created yet (it needs `LOG_LEVEL`) |
   | `process.exit(1)` | Exit code 1 = failure. In Kubernetes this shows as a crash, so a bad config never serves traffic |
   | `const config = {...}` | Maps the env names to the names the rest of the code already uses. Nothing below this changed |

   **Tested locally** (bad and good values):
   ```
   {"level":"fatal","msg":"invalid config","errors":["PORT must be <= 65535",
    "LOG_LEVEL must be equal to one of the allowed values","MAX_ORDER_QTY must be integer"]}
   ```
   All 3 problems in one run, exit code 1. With good values the app starts and
   logs `"config":{"port":3999,"logLevel":"info","maxOrderQty":5}`.

   **Version 1.2.1:** a PATCH. The API is unchanged; only internal behaviour
   changed. The version is now typed in **6 places**:

   | Place | Set by |
   |---|---|
   | `package.json` + `package-lock.json` | `npm version 1.2.1 --no-git-tag-version` (updates both, no git tag) |
   | Image tag in `docker build -t` | Typed by you |
   | `image:` in `deployment.yaml` | Edited by hand |
   | `version` label: Deployment, Pod template, ConfigMap, Service | Edited by hand |

   Easy to get out of sync. Helm (Stage 11) makes it one value; CI (Stage 13) sets
   it from Git. Listed in Production readiness.

   **Part 2: Build and load 1.2.1**
   ```powershell
   cd C:\project\kubernetes\practice-project\app\orders
   docker build -t orders:1.2.1 .
   kind load docker-image orders:1.2.1 --name orderflow
   cd C:\project\kubernetes\practice-project
   ```
   | Command | What it does |
   |---|---|
   | `cd ...\app\orders` | Into the app folder: the build context with the Dockerfile |
   | `docker build -t orders:1.2.1 .` | Builds the image. `-t` = name:tag. `.` = use this folder as the build context. `npm ci` inside installs `env-schema` from the lock file |
   | `kind load docker-image orders:1.2.1 --name orderflow` | Copies the image to all 3 nodes (local stand-in for a registry, Stage 4). `--name` = which kind cluster |
   | `cd ...\practice-project` | Back to the project root |

   **Part 3: Roll out 1.2.1**
   ```powershell
   kubectl config current-context
   kubectl apply -f stages/03-namespaces-config/manifests/configmap.yaml
   kubectl apply -f stages/03-namespaces-config/manifests/service.yaml
   kubectl apply -f stages/03-namespaces-config/manifests/deployment.yaml
   kubectl rollout status deployment orders
   kubectl get pods -L app.kubernetes.io/version
   kubectl logs deploy/orders | Select-String config
   ```
   | Command | What it does |
   |---|---|
   | `kubectl config current-context` | Safety check. Must print `kind-orderflow` |
   | `kubectl apply -f configmap.yaml` | Only the `version` label changes. Expect `configured` |
   | `kubectl apply -f service.yaml` | Only the `version` label changes. Its selector doesn't include `version`, so traffic isn't affected. Expect `configured` |
   | `kubectl apply -f deployment.yaml` | New image + new template label = rolling update. Expect `configured` |
   | `kubectl rollout status deployment orders` | Waits until all 3 new Pods are ready |
   | `kubectl get pods -L app.kubernetes.io/version` | Expect 3 Pods with `VERSION 1.2.1` |
   | `kubectl logs deploy/orders \| Select-String config` | The startup line from one Pod. Expect `"config":{"port":3000,"logLevel":"info","maxOrderQty":5}`: `PORT` came from the default, the other two from the ConfigMap |

   Seeing `VERSION 1.2.1` is the proof the running Pods have the new code (step 8
   of the release process in 5b). The app looks the same because only the
   startup check changed (a PATCH). The new behaviour shows only with a bad
   setting: see Break it.

   **Files vs cluster:** the YAML files said `1.2.1` as soon as they were edited,
   but the cluster still ran `1.2.0` until `kubectl apply`. Files = the wish;
   cluster = the reality. `kubectl diff -f <file>` shows the difference before you
   apply.

   Real result (ReplicaSets after the rollout):

   | ReplicaSet | Image | Version | Pods |
   |---|---|---|---|
   | `orders-69b7f96b75` | `orders:1.2.0` | 1.2.0 | 0 (kept for `rollout undo`) |
   | `orders-54d6cf74d7` | `orders:1.2.1` | 1.2.1 | 3 |

### Note: how real projects handle tokens (JWT)

User tokens like JWTs are **not** stored in env vars. They arrive with each request:
```
1. User logs in ──► Identity Provider (Keycloak, Auth0, AWS Cognito, Microsoft Entra ID)
2. IdP returns a JWT (signed token: "user=alice, role=admin, expires=10:30")
3. App/browser calls API with header:  Authorization: Bearer <JWT>
4. API checks the signature with the IdP's PUBLIC key (from a JWKS URL)
5. Valid + not expired + role=admin → allowed
```
| Signing type | API needs | Secret? | Where in Kubernetes |
|---|---|---|---|
| RS256 / ES256 (most common) | Issuer URL + JWKS URL (public key) | No | ConfigMap |
| HS256 (shared secret) | The signing secret | Yes | Secret (file mount or external manager) |

With RS256 the API holds no secret: only the IdP can create tokens, anyone can verify.

**What is Keycloak, and how is it used in real work?**
A login server (Identity Provider). It handles who you are and what you may do,
so apps don't each build their own login.
```
          ┌──────────────┐
 user ───►│  Keycloak    │  checks password / MFA / Google login
          │  (login)     │  issues a signed JWT
          └──────┬───────┘
                 │ JWT
    ┌────────────┼────────────┐
    ▼            ▼            ▼
 Orders API   Payment API   Admin panel   ← only verify the JWT, store no passwords
```
Restaurant view: the reception desk checks your ID once and gives you a
wristband (JWT). Every kitchen and bar just checks the wristband.

| Feature | Example |
|---|---|
| Login and single sign-on | Log in once, use every company app |
| Users, groups, roles | `alice` = customer, `bob` = admin |
| Social / company login | "Login with Google / Microsoft / GitHub" |
| MFA | Codes, authenticator apps, passkeys |
| Tokens (OIDC / OAuth2) | Issues JWTs that APIs verify |
| Machine-to-machine | Service A gets a token to call service B |

- Platform team: runs Keycloak (database, HTTPS, backups).
- Dev team: registers the app as a "client"; the API only verifies JWTs.
- Security team: password rules, MFA, session timeouts, in one place.

Alternatives: self-hosted Keycloak (most common), Authentik, Zitadel, Dex;
managed Auth0, Okta, AWS Cognito, Microsoft Entra ID, Firebase Auth.
Same pattern everywhere.

**Is Keycloak used in real projects?** Yes, widely. The real choice is "run it
yourself or pay a cloud service".
- Used by banks, telecoms, governments, large enterprises (data must stay
  in-house), and Red Hat / OpenShift shops (Red Hat sells a supported build).
- A CNCF project (same foundation as Kubernetes): mature and trusted.

| Choose | When |
|---|---|
| Keycloak (self-hosted) | Data must stay in-house, many users (per-user pricing gets costly), deep customization, a platform team exists |
| Managed (Auth0, Okta, Cognito, Entra) | Small team, zero ops wanted, fast setup, already on that cloud |

Worth learning either way: OIDC, JWT, JWKS, roles and clients work the same in
all of them, and running it in Kubernetes is real platform work.

**How does it work in banking?** (general patterns; specific bank users not named)

| Who logs in | Example | What the IdP does |
|---|---|---|
| Customers | Mobile app, online banking | Login, MFA, device binding, session limits |
| Employees | Branch staff, back office | SSO with LDAP / Active Directory, roles per department |
| Partner apps (open banking) | Budgeting app reads your account with consent | OAuth2 consent, strict client security (FAPI) |

A money transfer:
```
1. Customer logs in       → Keycloak: password + MFA (app push / passkey)
                            → JWT: "user=alice, level=normal"
2. Views balance          → Accounts API checks JWT → allowed
3. Sends $10,000          → Payments API: "this needs extra proof"
4. Step-up auth           → Keycloak asks for a fresh MFA confirmation
                            → new JWT: "level=high, valid 5 minutes"
5. Payment allowed        → Payments API checks level=high → transfer done
```
**Step-up authentication**: stronger login only for risky actions.

| Keycloak feature | Why banks need it |
|---|---|
| FAPI support (Financial-grade API) | Stricter OAuth rules required by open-banking standards |
| CIBA (decoupled login) | Call-center agent starts an action; customer approves on their phone |
| mTLS / DPoP tokens | A stolen token is useless without the client's own key |
| Client policies | Force all partner apps to follow security rules |
| LDAP / Active Directory | Employees use existing work accounts |
| Brute-force protection, audit events | Lock out attackers; records for regulators |

Why banks often self-host: data-location rules, millions of customers (per-user
cloud pricing gets costly), full control over login flows and audits.
Around it: a Keycloak cluster, highly available database, HTTPS, a Web
Application Firewall, fraud-detection signals, 24/7 monitoring.

Restaurant view: a bank is a restaurant with a vault. The wristband gets you a
table; the vault door needs a fresh ID check.

**How this project uses Keycloak**: one login for the whole Orderflow platform.

| User | Role | Can do |
|---|---|---|
| `alice` | `customer` | Create and see orders |
| `bob` | `admin` | Everything, including `DELETE /orders` |
| later: `carol` | `support` | See all orders, not delete (Stage 10) |

| Stage | Keycloak's job |
|---|---|
| 3 (now) | Customers log in, get a JWT. Orders API: login needed to order, admin role to delete |
| 5 Ingress | Real address and later HTTPS; browser login possible |
| 6 Postgres | Users stored in Postgres, survive restarts |
| 7 Microservices | Service-to-service tokens: Orders calls Payment/Inventory with its own token (client credentials flow) |
| 8 Resilience | Keycloak down? Cached public keys keep APIs working |
| 10 Security | Tighter roles, short token lifetimes, external secret manager |
| 12 Observability | Login failures and token errors on dashboards |
| 15+ AI track | LLM gateway uses the JWT's user for per-user rate limits and cost |

Stage 3 flow:
```
alice ──login──► Keycloak (namespace auth) ──JWT──► alice
alice ──POST /orders + JWT──► Orders API (namespace orderflow)
                                 │ verify signature with Keycloak's public key
                                 ▼
                              role customer → order created
alice ──DELETE /orders + JWT──► role not admin → 403 Forbidden
bob   ──DELETE /orders + JWT──► role admin     → 204 cleared
```
The Orders API stores only Keycloak's address (ConfigMap). No passwords, no secret keys.

**Is Keycloak free?** Yes, fully. No free-vs-paid feature split.

| | Keycloak (community) | Red Hat build of Keycloak |
|---|---|---|
| Price | Free | Paid subscription |
| License | Open source (Apache 2.0): commercial use, changes, no limits | Same code base |
| Features | All features, no user limits | Same features |
| You pay for | Nothing | Support: help desk, patch timelines, long-term versions, certifications |

- The software is free; the real cost is running it (servers, database,
  backups, upgrades, on-call people).
- Large enterprises often buy the subscription for someone to call at 3 a.m.
  and for compliance paperwork, not for features.
- Managed services (Auth0, Okta, Cognito) have free tiers with limits, then
  charge per user. With millions of users that adds up.
- This project uses the free community image `quay.io/keycloak/keycloak`.

| Where the check happens | Example |
|---|---|
| In the app | Fastify plugin `@fastify/jwt` |
| At the edge | API gateway / Ingress (Kong, Envoy) checks JWTs before the app (Stage 5) |
| Service mesh | Istio checks JWTs between services |

What Secrets really hold in production: credentials the app uses to log **in
to other systems**: database password (Stage 6), third-party API keys (Stripe,
SendGrid), HS256 signing keys, TLS certificates.

Ways to deliver a secret to a Pod, simplest to most secure:

| Way | How | Notes |
|---|---|---|
| Env var from a Secret | `envFrom: secretRef` | Very common. Visible via `env`, inherited by child processes, leaks in crash dumps, needs restart to change |
| File from a Secret | Mounted at e.g. `/etc/secrets/...` | Safer: not in the environment; file auto-updates when the Secret changes |
| External secret manager | Vault, AWS Secrets Manager, Azure Key Vault + External Secrets Operator or CSI driver | Standard in serious production (Stage 10) |
| No secret at all | Workload identity (AWS IRSA, GKE Workload Identity) | Best for calling cloud services |

## Inspect

**The problem:** we applied YAML and saw `Running`, but never looked at what
Kubernetes actually stored, added, or did.

**The purpose:** look inside: the live objects, how settings reach a Pod, who owns
what, and what each controller did.

**If we don't:** when something breaks in production, you won't know where to
look. You trust your file, but the cluster may differ.

**After:** you can read any live object, spot defaults Kubernetes filled in, trace
a Pod back to its Deployment, and read the timeline of what happened.

**Restaurant:** after the kitchen opens, walk in with a clipboard: read the
manager's real plan board (live YAML), each cook's instruction sheet (env), the
chain of command (owners), and the kitchen log book (events).

**Part 1: The live Deployment (your file + what Kubernetes added)**
```powershell
kubectl get deployment orders -o yaml
```
| Command | What it does |
|---|---|
| `kubectl get deployment orders` | Fetches the Deployment from the API server (stored in etcd) |
| `-o yaml` | Prints the whole stored object as YAML, not the short table |

Your file has about 40 lines; the live object has many more. Fields Kubernetes added:

| Field | Added by | Meaning |
|---|---|---|
| `metadata.uid` | API server | Unique ID for this object's life. A deleted and recreated `orders` gets a new uid |
| `metadata.creationTimestamp` | API server | When it was created (step 4, Part 4) |
| `metadata.generation` | API server | Goes up by 1 each time `spec` changes. Expect `2` (created on 1.2.0, changed to 1.2.1) |
| `metadata.resourceVersion` | API server | Changes on every write (spec or status). Used to detect conflicting updates |
| `annotations: deployment.kubernetes.io/revision` | Deployment controller | Rollout revision. Expect `"2"` |
| `annotations: kubectl.kubernetes.io/last-applied-configuration` | `kubectl apply` | A copy of your file, so the next apply knows which fields you removed |
| `spec.revisionHistoryLimit: 10` | Default | Old ReplicaSets kept for `rollout undo` |
| `spec.progressDeadlineSeconds: 600` | Default | A rollout that makes no progress for 10 minutes is marked failed |
| `spec.strategy.rollingUpdate: 25% / 25%` | Default | maxSurge / maxUnavailable (Stage 2) |
| `template.spec.restartPolicy: Always` | Default | A crashed container is always restarted |
| `template.spec.terminationGracePeriodSeconds: 30` | Default | Time between SIGTERM and kill |
| `template.spec.dnsPolicy: ClusterFirst` | Default | Pods use CoreDNS first (Stage 2) |
| `template.spec.schedulerName: default-scheduler` | Default | Which scheduler places the Pods |
| `template.spec.securityContext: {}` | Default | Empty: no Pod security settings yet (Stage 4) |
| `containers[].terminationMessagePath` | Default | File where a dying container can write its last words |
| `status.observedGeneration` | Deployment controller | The generation the controller has acted on. Equal to `generation` = it caught up |
| `status.replicas / readyReplicas / availableReplicas / updatedReplicas` | Deployment controller | Expect all `3` |
| `status.conditions` | Deployment controller | `Available: True` (enough Pods ready) and `Progressing: True, NewReplicaSetAvailable` (last rollout finished) |

**Spec vs status:** `spec` is the wish (you write it). `status` is the reality
(controllers write it). Every Kubernetes object works this way.

Real result, worth noticing:

| In the output | Meaning |
|---|---|
| `generation: 2`, `observedGeneration: 2` | Spec changed twice (created, then 1.2.1); the controller acted on both. If they differ, the controller is still catching up |
| `revision: "2"` | Rollout number 2. History before step 4 is gone |
| `version: 1.2.1` without quotes | Still text. The printer drops quotes when the value can't be read as a number. We quote it in the file because `1.2` would become a decimal number |
| `protocol: TCP`, `terminationMessagePolicy: File` | More defaults |
| `resources: {}`, `securityContext: {}` | Empty: no limits, no security settings (Stage 4) |
| `Progressing`: transition `10:19:06`, update `10:47:15` | Created in step 4; last rollout (1.2.1) finished at 10:47 |
| `terminatingReplicas: 0` | Newer status field: how many Pods are shutting down right now |
| no `managedFields` | Hidden by default. `--show-managed-fields` shows which tool set which field |

**Part 2: How the settings reach the Pod**

The Pod stores only a **reference** to the ConfigMap, not the values. When the
kubelet starts the container, it reads the ConfigMap and copies the values into
the container's environment. They are frozen from then on (see Break it).

```powershell
$pod = kubectl get pods -o name | Select-Object -First 1
$pod
kubectl get $pod -o jsonpath='{.spec.containers[0].envFrom}'
kubectl describe $pod
kubectl exec $pod -- env
```
| Command | What it does |
|---|---|
| `$pod = kubectl get pods -o name \| Select-Object -First 1` | `-o name` prints `pod/<name>` only. `Select-Object -First 1` keeps the first line. `$pod =` saves it in a PowerShell variable |
| `$pod` | Prints the saved name, e.g. `pod/orders-54d6cf74d7-xxxxx` |
| `kubectl get $pod -o jsonpath='{.spec.containers[0].envFrom}'` | The Pod's `envFrom`: only `{"configMapRef":{"name":"orders-config"}}`. No values stored in the Pod |
| `kubectl describe $pod` | Human-readable summary. Look at `Environment Variables from: orders-config ConfigMap Optional: false` and the `Events` at the bottom |
| `kubectl exec $pod -- env` | Runs `env` inside the container: the real values the app sees |

Real result: `envFrom` holds only `[{"configMapRef":{"name":"orders-config"}}]`;
`describe` shows `Environment Variables from: orders-config ConfigMap Optional: false`;
`env` shows `LOG_LEVEL=info` and `MAX_ORDER_QTY=5`. No `PORT`, so the app uses
its default 3000. Plus many variables we never set:

**Ports group 1: `KUBERNETES_*` = the Kubernetes API server**

| Variable | Value | Meaning |
|---|---|---|
| `KUBERNETES_SERVICE_HOST` | `10.96.0.1` | IP of the `kubernetes` Service in `default` |
| `KUBERNETES_SERVICE_PORT` | `443` | Its port (HTTPS) |
| `KUBERNETES_SERVICE_PORT_HTTPS` | `443` | Same port, by its name `https` |
| `KUBERNETES_PORT`, `KUBERNETES_PORT_443_TCP*` | `tcp://10.96.0.1:443` + pieces | Same address in an old format |

Every Pod gets these so code inside can find the API server. Our app doesn't use them.

**Ports group 2: `ORDERS_*` = our own Service ("service links")**

Kubernetes injects variables for every Service in the same namespace.

| Variable | Value | Meaning |
|---|---|---|
| `ORDERS_SERVICE_HOST` | `10.96.16.209` | The `orders` Service IP |
| `ORDERS_SERVICE_PORT` | `80` | The Service port |
| `ORDERS_SERVICE_PORT_HTTP` | `80` | Same port, by its name `http` |
| `ORDERS_PORT` | `tcp://10.96.16.209:80` | Old Docker-links format: protocol + IP + port |
| `ORDERS_PORT_80_TCP_ADDR` / `_PORT` / `_PROTO` | IP / `80` / `tcp` | The same, split into pieces |

Pattern: Service name in capitals (`-` becomes `_`) + `_SERVICE_HOST` etc.

Why production turns service links off (`enableServiceLinks: false`, Stage 4):
- **Legacy:** from Docker links (~2014). Real apps use DNS (`orders`), which always works.
- **Unreliable:** only Services created *before* the Pod appear.
- **Name clashes:** a Service named `redis` injects `REDIS_PORT=tcp://10.96.x.x:6379`;
  apps reading `REDIS_PORT` and expecting `6379` break. A well-known real bug.
- **Slow at scale:** hundreds of Services = thousands of variables per Pod, slower startup.

Other lines in the output:

| Item | Meaning |
|---|---|
| `HOSTNAME`, `PATH`, `HOME` | Standard. `HOSTNAME` = Pod name |
| `NODE_VERSION`, `YARN_VERSION` | From the `node:24-alpine` base image |
| `NODE_ENV=production` | From our Dockerfile |
| `Controlled By: ReplicaSet/orders-54d6cf74d7` | The owner (Part 3 goes deeper) |
| `Image ID: import-2026-12-14@sha256:...` | `kind load` imported it; the sha256 digest is the image's exact fingerprint |
| `Host Port: 0` | Not exposed on the node itself; reached only through the Pod IP / Service |
| `Mounts: /var/run/secrets/kubernetes.io/serviceaccount` | API token mounted automatically. Our app doesn't need it: production sets `automountServiceAccountToken: false` (Stage 4, 10) |
| `QoS Class: BestEffort` | No requests/limits = first Pod evicted when a node runs short of memory (Stage 4) |
| `Tolerations: not-ready / unreachable 300s` | Added by default: if its node dies, the Pod waits 5 minutes before being replaced elsewhere |
| `Events: ... already present on machine` | `IfNotPresent`: the kubelet used the image already on the node |

**Part 3: The owner chain (who creates and deletes what)**
```powershell
kubectl get $pod -o jsonpath='{.metadata.ownerReferences[0].kind}/{.metadata.ownerReferences[0].name}'
kubectl get replicaset -o jsonpath='{.items[0].metadata.ownerReferences[0].kind}/{.items[0].metadata.ownerReferences[0].name}'
kubectl get deployment orders -o jsonpath='{.metadata.ownerReferences}'
```
| Command | What it does |
|---|---|
| 1st jsonpath | The Pod's owner. Expect `ReplicaSet/orders-54d6cf74d7` |
| 2nd jsonpath | `.items[0]` = first ReplicaSet in the list. Its owner: expect `Deployment/orders` |
| 3rd jsonpath | The Deployment's owner: empty. It's the top; you own it |

```
You ──apply──► Deployment ──owns──► ReplicaSet ──owns──► Pod
Delete the owner → the garbage collector deletes what it owns (unless --cascade=orphan)
```

**Part 4: Events (what each controller did)**

`rollout restart` replaces all Pods with identical new ones. It is the real-world
way to restart an app (e.g. to pick up a changed ConfigMap, see Break it), and
it creates fresh events to read. Events are kept for only 1 hour.
```powershell
kubectl rollout restart deployment orders
kubectl rollout status deployment orders
kubectl events
```
| Command | What it does |
|---|---|
| `kubectl rollout restart deployment orders` | Adds annotation `kubectl.kubernetes.io/restartedAt` to the Pod template. A changed template = a normal rolling update with no downtime |
| `kubectl rollout status deployment orders` | Waits until done |
| `kubectl events` | All events in the namespace, oldest first |

Who writes which event:

| From (column) | Reason | Meaning |
|---|---|---|
| `deployment-controller` | `ScalingReplicaSet` | Scales the new ReplicaSet up and the old one down, step by step |
| `replicaset-controller` | `SuccessfulCreate` / `SuccessfulDelete` | Creates or deletes Pods to match the wanted count |
| `default-scheduler` | `Scheduled` | Picks a node for each new Pod |
| `kubelet` | `Pulled`, `Created`, `Started` | On the node: image ready, container created, started |
| `kubelet` | `Killing` | Sends SIGTERM to an old Pod's container |

**Part 5: The live Namespace**
```powershell
kubectl get namespace orderflow -o yaml
```
| Field | Meaning |
|---|---|
| `labels: kubernetes.io/metadata.name` | Added by Kubernetes to every namespace. NetworkPolicies select namespaces by it (Stage 10) |
| `spec.finalizers: [kubernetes]` | Blocks the delete until everything inside is gone. Why a deleted namespace shows `Terminating` (step 1) |
| `status.phase: Active` | `Active` or `Terminating` |

## Break it

Each exercise: what we break, why it matters in real life, what to expect, the fix.
Always run `kubectl config current-context` first (must be `kind-orderflow`).

**1. Change a ConfigMap value: running Pods don't notice**

**Why it matters:** teams change a setting, see no effect, and think the change
failed. Env vars are copied into the container only when it starts (Inspect Part 2).

```powershell
kubectl edit configmap orders-config
kubectl exec deploy/orders -- printenv MAX_ORDER_QTY
kubectl rollout restart deployment orders
kubectl rollout status deployment orders
kubectl exec deploy/orders -- printenv MAX_ORDER_QTY
kubectl diff -f stages/03-namespaces-config/manifests/configmap.yaml
kubectl apply -f stages/03-namespaces-config/manifests/configmap.yaml
kubectl rollout restart deployment orders
```
| Command | What it does |
|---|---|
| `kubectl edit configmap orders-config` | Opens the live object in Notepad. Change `MAX_ORDER_QTY: "5"` to `"3"`, save, close. Expect `configmap/orders-config edited` |
| `kubectl exec deploy/orders -- printenv MAX_ORDER_QTY` | Prints one variable inside a Pod. Expect still `5`: the Pod copied the value at start |
| `kubectl rollout restart deployment orders` | New Pods = values read again |
| `kubectl rollout status deployment orders` | Waits until done |
| `kubectl exec ... printenv MAX_ORDER_QTY` (2nd time) | Now `3` |
| `kubectl diff -f configmap.yaml` | Shows how the live object differs from your file (`-` live, `+` file). Expect `3` vs `5`: **drift** |
| `kubectl apply -f configmap.yaml` | Puts the file's value (`5`) back. The file is the source of truth |
| `kubectl rollout restart deployment orders` | Pods pick up `5` again |

**Lesson:**
- ConfigMap change = restart needed. In production this is automated: Helm puts a
  hash of the config in a Pod annotation (`checksum/config`), or Kustomize gives
  each ConfigMap version a new name. Either way a config change becomes a
  normal rolling update (Stage 11).
- `kubectl edit` creates drift between the cluster and Git. Never in production;
  GitOps (Stage 13) detects and reverts it.

**2. A bad setting: 1.2.1 refuses to start, users are not affected**

**Why it matters:** this is what step 5 built. A typo must stop the rollout,
not reach customers.

```powershell
kubectl edit configmap orders-config
kubectl rollout restart deployment orders
kubectl rollout status deployment orders --timeout=60s
kubectl get pods
kubectl logs <crashing-pod-name>
kubectl apply -f stages/03-namespaces-config/manifests/configmap.yaml
kubectl rollout restart deployment orders
kubectl rollout status deployment orders
```
| Command | What it does |
|---|---|
| `kubectl edit configmap orders-config` | Set `MAX_ORDER_QTY: "abc"` and `LOG_LEVEL: "loud"`, save, close |
| `kubectl rollout restart deployment orders` | Starts a rollout; new Pods read the bad values |
| `kubectl rollout status ... --timeout=60s` | `--timeout` = stop waiting after 60s. Expect `timed out`: the rollout is stuck |
| `kubectl get pods` | Expect 1 new Pod in `CrashLoopBackOff` (or `Error`) and the 3 old Pods still `Running`. maxUnavailable 25% of 3 rounds down to 0, so no old Pod is removed until a new one is ready |
| `kubectl logs <crashing-pod-name>` | Expect one line: `{"level":"fatal","msg":"invalid config","errors":["LOG_LEVEL must be equal to one of the allowed values","MAX_ORDER_QTY must be integer"]}` |
| `kubectl apply -f configmap.yaml` | Restores the good values from the file |
| `kubectl rollout restart` + `status` | A fresh rollout with good values. Expect `successfully rolled out` |

**Lesson:** fail fast + rolling update = a bad config never serves traffic. The
old Pods kept serving the whole time. (Without the schema, a bad `LOG_LEVEL`
would crash with a confusing stack trace, or a bad value would slip through.)
A stuck rollout is marked failed after `progressDeadlineSeconds` (600s).

**3. Missing ConfigMap: the Pod can't even be created**

**Why it matters:** a common mistake: deploying the app before its config, or
deleting a ConfigMap someone thought was unused.

```powershell
kubectl delete configmap orders-config
kubectl get pods
kubectl rollout restart deployment orders
kubectl get pods
kubectl events | Select-String orders-config
kubectl apply -f stages/03-namespaces-config/manifests/configmap.yaml
kubectl rollout status deployment orders
```
| Command | What it does |
|---|---|
| `kubectl delete configmap orders-config` | Deletes it |
| `kubectl get pods` | Expect the 3 Pods still `Running`: they copied the values at start |
| `kubectl rollout restart deployment orders` | New Pods need the ConfigMap |
| `kubectl get pods` | Expect 1 new Pod `CreateContainerConfigError`; old Pods still `Running` |
| `kubectl events \| Select-String orders-config` | Filters events. Expect `Error: configmap "orders-config" not found` from the kubelet |
| `kubectl apply -f configmap.yaml` | Recreates it. The kubelet retries on its own; the Pod starts |
| `kubectl rollout status deployment orders` | Expect `successfully rolled out` |

**Lesson:** `CreateContainerConfigError` = the Pod spec references something
missing (ConfigMap, Secret, key). `describe` or `events` names it. The app never
ran, so `kubectl logs` has nothing. `Optional: false` (the default) is right
here: an app without its config should not start.

**4. Call a Service from another namespace**

**Why it matters:** in Stage 7 services live in different namespaces and must
call each other. The short name works only inside the same namespace.

```powershell
kubectl run dns-test -n default --rm -it --restart=Never --image=busybox:1.37 -- wget -qO- -T 3 http://orders/healthz
kubectl run dns-test -n default --rm -it --restart=Never --image=busybox:1.37 -- wget -qO- -T 3 http://orders.orderflow/healthz
```
| Command | What it does |
|---|---|
| `kubectl run dns-test` | Creates a one-off Pod named `dns-test` |
| `-n default` | In the `default` namespace, not `orderflow` |
| `--rm -it` | Attach to it (`-it` = interactive terminal) and delete it when it exits |
| `--restart=Never` | A plain Pod, not restarted after it exits |
| `--image=busybox:1.37` | Tiny image with basic tools (`wget`), pinned version |
| `-- wget -qO- -T 3 <url>` | After `--`: the command to run. `-q` quiet, `-O-` print the body, `-T 3` 3s timeout |
| URL `http://orders/healthz` | Expect `wget: bad address 'orders'`: from `default`, `orders` is looked up as `orders.default.svc.cluster.local`, which doesn't exist |
| URL `http://orders.orderflow/healthz` | Expect `{"status":"ok","pod":"orders-..."}`: `<service>.<namespace>` works from anywhere |

**Lesson:** same namespace: `orders`. Other namespace: `orders.orderflow` (full
name `orders.orderflow.svc.cluster.local`). Namespaces separate names, not
network: any Pod can still reach any Service until NetworkPolicy (Stage 10).

## Production notes
| Item | In this stage | Production equivalent |
|---|---|---|
| Namespace per app | Yes | Same; plus ResourceQuota and RBAC per namespace (Stage 10) |
| ConfigMap for settings | Yes | Same; one ConfigMap per environment (Helm values / overlays, Stage 11) |
| Named port, Service on 80 | Yes | Same |
| Standard `app.kubernetes.io/*` labels | Yes | Same; Helm adds them automatically (Stage 11) |
| Changing a selector | `--cascade=orphan`, new Deployment, switch the Service | Get labels right on day one. If a change is needed: the same orphan method, or a new Deployment name (blue/green) |
| Config validation | JSON Schema checked at startup, all errors at once, exit 1 | Same |
| Version source | Typed in 6 places (package files, image tag, labels) | One value from Helm (Stage 11), set by CI (Stage 13) |
| Config changes | `kubectl apply` + `rollout restart` by hand | Config hash in a Pod annotation (Helm) or hash-named ConfigMaps (Kustomize) so a change rolls out by itself (Stage 11); Git commit + GitOps (Stage 13) |
| Live edits | `kubectl edit` in Break it only | Never; GitOps detects and reverts drift (Stage 13) |
| Namespace isolation | Separate names only | Plus NetworkPolicy, RBAC, ResourceQuota (Stage 10) |
| Pod defaults | Service links on, API token auto-mounted | Both off (Stage 4) |
| Images | `kind load` | Registry (Stage 4), CI builds (Stage 13) |

## What I learned
(You fill this in, in your own words.)
