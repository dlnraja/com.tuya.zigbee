# scripts/autonomy

Autonomous decision layer (P3097). Runs in GitHub Actions only; no external agent needed.

| File | Purpose |
|---|---|
| `decide.js` | Deterministic engine: event → fix / hold / port / publish / defer from `config/autonomy-policy.json`, with confidence, scoped overrides and a bounded decision log. |
| `sanitize.js` | Third-party text is inert data: strips invisible characters, caps size, strict mfr/pid/DP/cluster formats, trusted-source allowlist. |
| `crash-triage.js` | Groups crash/diag reports by signature, ranks impact × users, maps known safe fix patterns. |
| `harvest-autointegrate.js` | P3619: token-free deterministic integration of forum harvest leads - cross-checks public Zigbee2MQTT/ZHA/deCONZ/Blakadder data, integrates only unambiguous couples via gated PR, parks the rest with evidence. |
| `harvest-second-opinion.js` | P3619 optional free second opinion for ambiguous leads (GitHub Models via GITHUB_TOKEN, Ollama local failover opt-in). Advisory only; deterministic guards decide. |

Rules: `docs/rules/AUTOMATION_FIRST.md`, `docs/rules/AUTONOMY_SAFETY.md`. Map: `docs/knowledge/AUTONOMY_MAP.md`.
