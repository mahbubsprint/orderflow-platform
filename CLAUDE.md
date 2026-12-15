# Orderflow Platform

Event-driven order platform, built stage by stage to learn Kubernetes.
Owner is a principal engineer learning by building. Roadmap: see stages/.

## Working rules
- Be precise. Short answers, answer exactly what was asked, no long recaps.
- One stage at a time. Plan first, wait for the user's "go", build, wait for review.
- Never start the next stage without approval.
- Before any new step, tool, library or code change, explain it in plain words first:
  the problem, the purpose, if we don't, after this step, and a restaurant analogy.
  A technical plan table alone is not enough. Then wait for "go".
- The user types the commands they are given. Never run those commands yourself, not
  even read-only ones. Wait for the pasted output, then verify from it.
  Run only your own separate checks.
- Every explanation given in chat (questions, "what happens if") also goes into the current
  stage README, without being asked.
- Give commands that can be copied and run as is: no `<placeholder>` (PowerShell reads `<`
  as an operator). Use variables, e.g. `$pod = kubectl get pods ... -o jsonpath=...`.

## Working on two computers (Windows and Mac)
- Git is the only bridge. Each computer has its own Claude session and its own kind cluster.
- Start: `git pull`, then continue from the current stage README.
- Stop: write "Next: ..." at the top of the current stage's Steps, then `/commit` (it pushes).
- Rebuild a missing cluster from the commands in "Commands" below and the stage manifests.

## Production standards
- Production-grade project. Always recommend the real-world best practice, never a demo shortcut.
- Local stand-ins (kind, kind load) must name their production equivalent and be listed
  in README "Production readiness" until the stage that closes them.
- Never invent fake use cases to teach a feature; teach it where it is really needed.
- Every app object: standard labels app.kubernetes.io/name, /instance, /version, /component,
  /part-of, /managed-by. Selectors use only /name and /instance (they never change).
  Shared objects (Namespace): /name, /part-of, /managed-by.
- From Stage 4: probes, requests/limits, securityContext (runAsNonRoot, readOnlyRootFilesystem,
  drop ALL capabilities, seccomp RuntimeDefault), base images pinned by digest.
- Every stage has an "Inspect" section: live YAML, events, owners, logs, what controllers did.

## Git workflow (real-world practice)
- Each stage on its own branch: `stage/NN-name` (e.g. `stage/00-foundations`).
- Open a PR to main, user reviews, then merge. Never commit stage work directly to main.
- Branch names and commit messages must be human readable: plain English, no jargon or abbreviations.
- Commit format: `type: plain-English summary` (`feat`, `fix`, `docs`, `chore`). Use `/commit` to commit.
- Never add Co-Authored-By or other attribution lines to commits or PRs.
- Stages 0-12 deploy by hand (kubectl). From Stage 13, deploy only via CI + GitOps.

## Roles
- Label every task with its owner: [Platform] (cluster, ingress, policies, pipelines) or [Dev] (app code, Dockerfile, app manifests/values).

## Cluster safety
- Only use kind clusters. Context must start with `kind-`.
- Run `kubectl config current-context` before any apply, scale, or delete.
- Never touch a non-kind context. Enforced by hook in .claude/hooks/.

## Docs
- One README per stage: stages/NN-name/README.md. No other doc files.
- Use the stage-docs skill to keep it updated. Never edit "What I learned".

## Code and manifests
- App: Node.js in app/. Containers run as non-root, multi-stage Dockerfile.
- Manifests in stages/NN-name/manifests/. Follow "Production standards" above.
- Prefer plain YAML until Stage 11 (Helm).

## Commands
- Create cluster (Docker Desktop must be running): kind create cluster --config stages/00-foundations/kind-config.yaml
- Delete cluster: kind delete cluster --name orderflow
- Context: kind-orderflow. App namespace (context default from Stage 3): orderflow

## Layout
app/  stages/  .claude/
