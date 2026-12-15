# Orderflow Platform

A production-grade, event-driven order platform on Kubernetes, built step by step.
Orders come in, payment is processed, inventory is reserved, and the customer is notified.
AI features (fraud scoring, recommendations, an LLM gateway) come later.

## Goal
Build one real system the way production teams do, from a single Pod to a scalable,
observable, secure platform. Every stage adds one idea, follows real-world best
practice, and is inspected and reviewed before the next.

## Stack
Kubernetes (kind locally, EKS or GKE at go-live) · Node.js · Docker · kubectl · Helm and Argo CD (from Stage 7)

> **Roadmap below is a DRAFT (2026-12-15), waiting for approval.** Stages 0-3 are done
> and keep their numbers. Stage numbers from 5 onward replace the old roadmap.

## How we work (real team model)
You play every team. Each service is owned by one **[Dev]** team; one **[Platform]** team
runs the shared environment (kind stands in for the cloud until Stage 24).

| Rule | What it means here |
|---|---|
| One owner per service | Each service has its own folder, database, API contract, tests, dashboard and runbook |
| Database per service | No service reads another service's tables. Data is shared only through APIs or events |
| Contract first | A new API or event is written in `contracts/` (OpenAPI / AsyncAPI) and reviewed by its consumers **before** code |
| Work in parallel | A consumer builds against a mock generated from the contract, without waiting for the provider |
| Don't break consumers | Contract tests in CI block any change that breaks a consumer. Changes are additive; removal only after all consumers move (expand / contract) |
| Ask Platform via a ticket | Dev needs a database, topic or queue → GitHub issue → Platform pull request (or a self-service resource in the service's chart) |
| Deploy independently | Each service has its own pipeline and version. No shared "release day" |
| Laptop vs cluster | Dev: service + docker compose, no Kubernetes. Platform: kind as the "cloud". Shared environments only via Git + Argo CD |
| Decisions written down | Each new service or big choice gets a short decision record in its stage README |

```
 Dev (laptop)                     CI (every pull request)                  Environments (Argo CD)
 code + tests ── pull request ──► lint · types · unit · component ──merge──► dev ── e2e, smoke ──► prod
 compose deps                      integration · contract · security          │                    ▲
                                   build · scan · push image                  └── promotion PR ────┘
```

## Service map (what we build)
```
                         Browser (storefront)
                                │ HTTPS
                                ▼
          Keycloak ◄──── Gateway (routing, JWT check, rate limit)
          (login)               │
        ┌──────────┬────────────┼───────────┬─────────────────┐
        ▼          ▼            ▼           ▼                 ▼
    accounts    catalog ◄─gRPC─ cart      orders          order-status ──WebSocket──► browser
                   │                        │ outbox            ▲
                   └── events ──►  Kafka (order + product events) ── NATS ──┘
                                  │          │            │
                                  ▼          ▼            ▼
                              inventory   payments    notifications ── RabbitMQ jobs ──► email / invoice workers
                                             │ ▲
                                             ▼ │ webhook
                                      fake payment provider
```

| Service | Team | Owns data | Calls (sync) | Publishes | Consumes |
|---|---|---|---|---|---|
| gateway | Platform | — | all public APIs | — | — |
| identity | Platform | Keycloak (Postgres) | — | — | — |
| accounts | Accounts | Postgres | Keycloak admin API | AccountCreated | — |
| catalog | Catalog | Postgres + read replicas, Redis cache | — | ProductChanged, PriceChanged | — |
| cart | Cart | Redis | catalog (gRPC: prices) | — | PriceChanged |
| orders | Orders | Postgres + outbox | cart (checkout) | Order events | Stock and payment results |
| inventory | Inventory | Postgres | — | StockReserved / StockRejected | OrderPlaced, OrderCancelled |
| payments | Payments | Postgres | fake provider (HTTP + webhooks) | PaymentCaptured / PaymentFailed | Payment requests |
| notifications | Notifications | RabbitMQ queues | Mailpit (SMTP) | — | Order events → jobs |
| order-status | Orders | none (live only) | — | NATS messages | Order events |

Real-life note on "auth": teams rarely build login themselves. They run an identity provider
(Keycloak, Auth0, Cognito) and build a thin **accounts** service for profiles and addresses.

## Testing strategy
| Level | Checks | Tool | Runs | From stage |
|---|---|---|---|---|
| Static | Lint, format, types | ESLint, Prettier, TypeScript | Laptop + CI | 4 |
| Unit | One function or rule | node:test | Laptop + CI | 4 |
| Component | One service over HTTP, dependencies faked | Fastify `inject` | Laptop + CI | 4 |
| Integration | Service + real Postgres / Kafka / Redis | Testcontainers | CI | 10 |
| Migration | Schema change applies and is backward compatible | Migrations against Testcontainers | CI | 10 |
| Contract (HTTP) | Consumer and provider still agree | Pact | CI, blocks breaking changes | 14 |
| Contract (events) | Event schema stays compatible | Schema registry compatibility check | CI | 15 |
| Manifests | YAML valid, chart renders, policies pass | helm lint, kubeconform, helm-unittest, Kyverno CLI | CI | 6, 7, 22 |
| Security | Code, dependencies, image, config | Semgrep, npm audit, Trivy, SBOM | CI | 6 |
| Smoke | Deployed version answers | Argo CD PostSync Job | After every deploy | 7 |
| End-to-end | Whole customer journey (login → order → email) | Playwright + API flow tests | dev environment | 12 |
| Concurrency | No oversell under parallel buyers | Parallel tests + k6 | CI + dev | 16 |
| Resilience | Survives Pod, node, broker loss | Chaos Mesh, kill tests | dev, cloud | 17, 25 |
| Performance | Latency, throughput, limits | k6 (smoke, load, stress, spike, soak) | dev, cloud | 20, 24 |

Coverage gate in CI. A bug fix always starts with a failing test.

## Roadmap
### Phase A: Foundations (done)
| # | Build | Concepts | Kubernetes |
|---|---|---|---|
| 0 | Local cluster [Platform] | Tooling, safety hook | kind, kubectl, contexts, nodes, control plane overview |
| 1 | Orders API in a container [Dev] | Multi-stage Dockerfile, non-root | Pod, image, logs, exec |
| 2 | 3 replicas behind one address [Dev] | Stateless service | Deployment, ReplicaSet, rollout and undo, ClusterIP, DNS, EndpointSlices |
| 3 | Own namespace, external config [Dev] | 12-factor config, validation, SemVer | Namespace, ConfigMap, labels and selectors, owners and garbage collection |

### Phase B: One production-ready service
| # | Build | Concepts | Kubernetes | Tests added |
|---|---|---|---|---|
| 4 | Orders survives deploys, drains and noisy neighbours [Dev + Platform] *(in progress)* | Graceful shutdown, health endpoints, image digests | Probes, preStop, requests and limits, QoS, LimitRange, ResourceQuota, securityContext, Pod Security Admission, emptyDir, PodDisruptionBudget, `kubectl debug` / `top` / port-forward | Lint, unit, component |

### Phase C: The engineering system (real teams build this before features)
| # | Build | Concepts | Kubernetes | Tests added |
|---|---|---|---|---|
| 5 | Repo layout, team ownership, local dev loop, contracts [Both] | Monorepo, CODEOWNERS, trunk-based development, OpenAPI, TypeScript, docker compose, decision records | — (Dev works without Kubernetes) | Test pyramid set up |
| 6 | CI pipeline [Platform] | Pipeline stages, caching, SBOM, image signing basics, Renovate | imagePullSecrets, pulling from a real registry (GHCR), kubeconform | Security scans, coverage gate |
| 7 | Helm chart, dev and prod environments, GitOps [Platform] | Desired state, promotion by pull request, environments | Helm (library chart), Argo CD, ApplicationSet, sync waves, hooks, CRDs and controllers | Smoke Job, helm-unittest |
| 8 | API gateway and HTTPS [Platform] | L4 vs L7 load balancing, TLS, rate limiting, CORS | Gateway API, Service types (NodePort, LoadBalancer), externalTrafficPolicy | Gateway route tests |
| 9 | Observability [Platform] | Structured logs, correlation IDs, RED / USE metrics, tracing, SLIs, SLOs, alerting | DaemonSet, ServiceMonitor, kube-state-metrics, metrics-server | Alert rule tests |

### Phase D: Data and identity
| # | Build | Concepts | Kubernetes | Tests added |
|---|---|---|---|---|
| 10 | Orders stored in Postgres [Both] | Schema migrations, expand / contract, indexes, query plans, transactions | PV, PVC, StorageClass, StatefulSet, headless Service, Secrets, Job (migrations), init containers | Integration, migration |
| 11 | Database reliability [Platform] | Sync vs async replication, failover, read-your-writes, pooling, backups, PITR, RPO / RTO | Anti-affinity, topology spread, PodDisruptionBudget, PriorityClass, CronJob, VolumeSnapshot | Failover and restore drills |
| 12 | Login, accounts service, minimal storefront [Both] | OAuth2 / OIDC (code + PKCE, client credentials), JWT, JWKS rotation, roles and scopes, CSRF, OWASP API Top 10 | Secrets handling, ServiceAccount vs user identity | Auth tests, first end-to-end |

### Phase E: E-commerce services, each with its own technology
| # | Build | Concepts | Kubernetes | Tests added |
|---|---|---|---|---|
| 13 | Catalog service [Dev] | Read-heavy design, cache-aside, cache stampede, pagination, read replica routing | Second service in Helm, per-service config | Component, integration |
| 14 | Cart service (calls catalog) [Dev] | gRPC, timeouts, retries with jitter, circuit breaker, fallback, mocks from contracts | Headless Service and client-side load balancing (HTTP/2 pins to one Pod), CronJob (expired carts) | **Pact contract tests** |
| 15 | Order events with Kafka [Both] | Event-driven design, outbox, at-least-once delivery, dedup (inbox), partitions, ordering, consumer groups, schema evolution | Operators in depth (Strimzi), topic resources owned by Dev, broker spread and PodDisruptionBudget | Event contract tests |
| 16 | Inventory flash sale [Dev] | **Concurrency**: race conditions, isolation levels, row locks vs optimistic locking vs atomic update, Redis Lua, reservation expiry | Lease objects and leader election, races across replicas | Concurrency tests, k6 flash sale |
| 17 | Payments [Dev] | **Idempotency** keys, saga (orchestration vs choreography), compensation, webhooks with signatures, money as integers, reconciliation | CronJob (reconciliation), Pod killed mid-payment | Resilience tests |
| 18 | Notifications with RabbitMQ [Both] | Work queues, exchanges and routing, delayed retry, dead-letter queue, prefetch and backpressure, Kafka vs RabbitMQ | Operator-managed StatefulSet, quorum queues | Retry and DLQ tests |
| 19 | Live order status with NATS [Both] | Real-time fan-out, request / reply, WebSocket, which broker for which job (final comparison) | Long-lived connections, load balancing and draining WebSockets | Connection-drain tests |

### Phase F: Scale, harden, go live
| # | Build | Concepts | Kubernetes | Tests added |
|---|---|---|---|---|
| 20 | Performance and autoscaling [Both] | Load test types, bottleneck hunting with metrics and traces, Node profiling, capacity planning | HPA (CPU, custom metrics), KEDA (Kafka lag, queue length), VPA recommendations | k6 suite |
| 21 | Partitioning and sharding [Both] | Table partitioning vs sharding, shard key choice, hot partitions, resharding (driven by Stage 20 data) | Sharded stateful workloads | Load test re-run |
| 22 | Security hardening [Platform] | Least privilege, zero trust, secret rotation, supply-chain security | RBAC per team, NetworkPolicy (default deny, Cilium CNI, cluster rebuilt from Git), admission policies (Kyverno), image signature verification, audit logs, optional mTLS (service mesh) | Policy tests, DAST (OWASP ZAP) |
| 23 | Cluster operations [Platform] | Upgrades without downtime, disaster recovery, troubleshooting playbook | cordon and drain, cluster upgrade (blue / green cluster), etcd backup and restore, Velero, certificate rotation, control plane in depth | DR drill |
| 24 | Go live in the cloud [Platform] | Infrastructure as code, managed vs self-hosted, cost | Terraform, EKS or GKE, cloud LoadBalancer, zonal storage, Workload Identity, Karpenter, external-dns, Let's Encrypt | Full load test at scale |
| 25 | Chaos game days and SLOs [Both] | Error budgets, incident response, postmortems, runbooks | Failure behaviour across the cluster (Chaos Mesh) | Chaos experiments |
| 26+ | AI features (optional) | Fraud scoring, recommendations, LLM gateway | GPU scheduling basics, model serving | — |

Optional extras: search service (OpenSearch, CQRS read model), shipping service.

## Topic index (where each concept is learned)
| Area | Topics → stage |
|---|---|
| Kubernetes core | Pod 1 · Deployment / ReplicaSet 2 · Service, DNS, EndpointSlices 2 · Namespace, ConfigMap, labels 3 · Secrets 10 · StatefulSet, PV / PVC, StorageClass 10 · Job, init containers 10 · CronJob 11, 14, 17 · DaemonSet 9 · sidecars 9 |
| Kubernetes reliability | Probes, lifecycle hooks 4 · requests / limits, QoS 4 · PodDisruptionBudget 4, 11, 15 · affinity, topology spread 11 · PriorityClass 11 · leader election (Lease) 16 |
| Kubernetes networking | ClusterIP 2 · Gateway API, NodePort, LoadBalancer 8 · headless + client-side load balancing 14 · NetworkPolicy, CNI 22 · service mesh (optional) 22 |
| Kubernetes scaling | HPA, VPA, KEDA 20 · node autoscaling (Karpenter) 24 |
| Kubernetes security | securityContext, Pod Security Admission 4 · ServiceAccount 4, 12 · RBAC, admission policies, audit 22 |
| Kubernetes extensibility | CRDs, controllers 7 · operators 10, 15, 18 |
| Kubernetes operations | Contexts 0 · debug / top / port-forward 4 · ResourceQuota, LimitRange 4 · drain, upgrades, etcd backup 23 · managed clusters 24 |
| Delivery | CI 6 · Helm, Argo CD, environments 7 · Terraform 24 |
| Architecture | Database per service 10 · contracts 5, 14, 15 · sync vs async 14, 15 · event-driven, outbox 15 · saga 17 · CQRS (optional search) |
| Resilience | Graceful shutdown 4 · timeouts, retries, circuit breaker 14 · idempotency 17 · dead-letter queue 18 · chaos 25 |
| Data | Migrations 10 · replication, failover, backups 11 · caching 13 · concurrency 16 · partitioning, sharding 21 |
| Messaging | Kafka 15 · RabbitMQ 18 · NATS 19 |
| Security | OIDC, JWT 12 · OWASP 12, 22 · secrets management 10, 22 · supply chain 6, 22 |
| Observability | Logs, metrics, traces, SLOs 9 · alerts 9, 25 |
| Testing | See "Testing strategy" |
| Performance | Load testing 16, 20, 24 · profiling 20 · capacity planning 20 |

## Status
Stages 0-3 done. Stage 4 in progress.

## Production readiness
Known gaps between what runs now and production, and the stage that closes each.

| Area | Now | Production target | Closed in |
|---|---|---|---|
| Cluster | kind on one PC | Managed cluster (EKS, GKE, AKS), multiple zones | Local stand-in (YAML is the same) |
| Images | `kind load`, tags typed by hand | Registry, immutable tags + digest, scanning, built by CI | 4 (registry), 13 (CI) |
| Base image | `node:24-alpine` moving tag | Pinned by digest, regularly updated | 4 |
| Labels | Standard `app.kubernetes.io/*` labels | Same (closed) | 3 |
| Version source | Version typed in 6 places (package files, image tag, labels) | One value, set by Helm, then CI | 11, 13 |
| Config validation | Schema-validated at startup (`env-schema`) | Same (closed) | 3 |
| Health | No probes | Liveness, readiness, startup probes | 4 |
| Resources | No requests/limits | Requests and limits on every container | 4 |
| Shutdown | SIGTERM ignored (waits 30s, killed) | Graceful shutdown, drains requests | 4 |
| Pod security | Non-root only | Full securityContext, read-only filesystem, no capabilities | 4 |
| Pod defaults | Service links on, API token auto-mounted | `enableServiceLinks: false`, `automountServiceAccountToken: false` | 4 |
| Tests | None | Unit + integration tests, lint | 4 |
| Data | In memory, differs per Pod | Postgres with migrations and backups | 6, 6b |
| Secrets | None yet | Kubernetes Secrets, then external secret manager | 6, 10 |
| External access | port-forward only | Ingress with HTTPS | 5 |
| Authentication | None | Keycloak + JWT | 6c |
| Network policy | All Pods can talk to all Pods | Default deny, explicit allow | 10 |
| Observability | `kubectl logs` | Metrics, dashboards, alerts, tracing | 12 |
| Delivery | `kubectl apply` by hand | CI + GitOps (Argo CD) | 13 |

## Repo layout
- `stages/` — one folder per stage, with one README, manifests and exercises
- `app/` — Node.js services
- `CLAUDE.md`, `.claude/` — Claude Code project rules, permissions and safety hook

## Safety
Only local `kind` clusters are used. A hook blocks state-changing `kubectl`
commands against any other cluster.
