# PayLink — Deployment Options Comparison

This one-page comparison contrasts PayLink's **local Docker Compose deployment** (used in CI/CD on `main`) against two cloud alternatives across **cost**, **scaling**, and **operational risk**.

---

## Comparison Matrix

| Dimension | Option 1: Local Docker Compose (Current on `main`) | Option 2: Cloud Virtual Machine (e.g. AWS EC2 / Azure VM) | Option 3: Managed Container Service (e.g. AWS ECS Fargate / Google Cloud Run + Managed Postgres & Redis) |
|---|---|---|---|
| **Architecture Deployed** | Single-host Compose running `app`, `worker`, `db` (Postgres 15), `redis` (7), and 3 mock billers via self-hosted GitHub runner | Single cloud VM running Docker Compose (or systemd + Docker) with EBS/managed disk and Nginx reverse proxy | Serverless/managed containers for `app` & `worker`, paired with RDS PostgreSQL and ElastiCache/Memorystore Redis |
| **Estimated Monthly Cost** | **\$0 / month** (runs on team laptop; electricity/hardware already owned) | **~\$25–\$60 / month** (e.g., `t3.medium` 2 vCPU / 4 GB RAM + 30 GB SSD + static IP) | **~\$80–\$180+ / month** (managed Postgres ~\$30–\$60, managed Redis ~\$15–\$30, Fargate/Cloud Run compute + NAT/LB) |
| **Scaling Capability** | **Vertical only, single machine.** Good for development, demos, and ~100 req/s local benchmarks; zero multi-host failover | **Vertical scaling** (resize VM) up to host limits; horizontal scaling requires manual load balancer + extracting DB off the VM | **Automatic horizontal scaling** of `app` and `worker` containers based on CPU/RPS, plus read replicas and Multi-AZ DB failover |
| **Operational & Security Risk** | **High availability risk:** laptop sleep, Wi-Fi drops, power loss, or local disk failure takes the whole system offline; no public TLS by default; single-node data loss risk | **Moderate ops burden:** team owns OS patching, TLS renewal (Certbot), manual Postgres backups/snapshots, and single-VM SPOF | **Lowest infra/data-loss risk:** automated DB backups, Multi-AZ failover, TLS termination, IAM secrets; **higher cost/misconfiguration risk** (cloud bill surprises, VPC/IAM complexity) |
| **CI/CD & Rollback** | GitHub Actions pushes to `main` trigger `self-hosted` runner running `scripts/deploy-local.mjs`, tagging `:previous` before rebuild and auto-rolling back if `/health` fails | SSH/SSM deploy from GitHub Actions pulling tagged images from GHCR; rollback re-runs previous image tag | Blue/green or rolling revision deployment via ECS/Cloud Run; instant traffic shift back to previous task revision on failed healthcheck |

---

## Recommendation

1. **For University / Prototype / Lab Demo (Current Phase):** **Local Docker Compose + Self-Hosted Runner** is optimal — zero cloud cost, identical container topology across every teammate's machine (`docker compose up --build -d`), fast automated health checks, and instant `:previous` tag rollback.
2. **For Early Production Launch:** **Cloud VM** gives a predictable ~\$30/month budget with a public HTTPS endpoint while keeping the exact same `docker-compose.yml` workflow, provided automated daily `pg_dump` backups to object storage are enabled.
3. **For Scale (Millions of Monthly Bills):** **Managed Container Service + Managed Postgres/Redis** eliminates single-host downtime and lets `paylink_app` and `paylink_worker` autoscale independently during end-of-month utility billing spikes.
