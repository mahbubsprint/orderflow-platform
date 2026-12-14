# Orderflow Platform

A production-grade, event-driven order platform on Kubernetes, built step by step.
Orders come in, payment is processed, inventory is reserved, and the customer is notified.
AI features (fraud scoring, recommendations, an LLM gateway) come later.

## Goal
Build one real system the way production teams do, from a single Pod to a scalable,
observable, secure platform. Every stage adds one idea, follows real-world best
practice, and is inspected and reviewed before the next.

## Stack
Kubernetes (kind, local) · Node.js · Docker · kubectl · Helm (from Stage 5)

## Roadmap
| Stage | Topic |
|---|---|
| 0 | Claude setup + local kind cluster |
| 1 | First Pod + Dockerfile |
| 2 | Deployment + Service |
| 3 | Namespaces and configuration: namespace, ConfigMap, standard labels, validated config |
| 4 | Production-ready Pods: probes, limits, graceful shutdown, securityContext, local registry, pinned base image, tests and lint |
| 5 | Ingress + HTTPS |
| 6 | Postgres StatefulSet + Secrets (database credentials) |
| 6b | Database operations: replicas, failover, backups, connection pooling, Redis caching |
| 6c | Identity: Keycloak (Postgres, HTTPS, PKCE login) + JWT in the API |
| 7 | Split into services + event broker |
| 8 | Retries, idempotency, dead-letter queue |
| 9 | Autoscaling (HPA, KEDA) + load test |
| 10 | Security hardening: RBAC, NetworkPolicy, external secret manager |
| 11 | Helm chart |
| 12 | Observability |
| 13 | CI + GitOps |
| 14 | Chaos drills |
| 15+ | AI features |

## Status
Stages 0-2 done. Stage 3 in progress.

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
