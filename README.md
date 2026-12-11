# LeBoard

**The open-source control room to run 20+ coding agents and actually learn while you build.**

Stop babysitting 28 terminals, skimming walls of markdown, and losing your own mental model while agents ship code faster than you can read. **LeBoard** brings Claude Code, Codex, and multi-agent workflows into one calm, local-first control room: visual decisions, living artifacts, a personal LLM wiki that compounds as you work, agent groups, a live work board, and embedded voice/overlay control.

Local-first · Loopback-only (`127.0.0.1`) · Your native tools keep their permissions and history · MIT License

### 2m40s Walkthrough (1080p, plays inline)

https://github.com/user-attachments/assets/66cdaa58-3c54-4adf-8e1a-e7bb5c7a2b74

*(28 terminals vs. LeBoard · Visual Decision Inbox · Living Artifacts · Personal LLM Wiki · Agent Groups · Work Board · Hey Clicky · [Full interactive essay & 397-prompt audit](https://frenchtoken-tpmirtw4mq-ew.a.run.app/article-1/))*

<p align="center">
  <img src="docs/screenshots/inbox.png" alt="LeBoard Visual Decision Inbox showing live option previews and trade-offs" width="100%" />
  <br />
  <em>Visual Decision Inbox (synthetic demo data)</em>
</p>

---

## Why LeBoard?

Running one coding agent in a terminal is easy. Running ten or twenty across real repositories hits two walls:

1. **Coordination breaks down.** You spend your day switching tabs, re-reading long diffs, and answering repetitive approval prompts across scattered terminals.
2. **You stop learning.** When agents design, code, and debug in the dark, your throughput rises while your engineering judgment atrophies.

LeBoard is built around **Learn While You Build**: agents run in parallel, surface only the decisions that matter in visual form, publish interactive artifacts you can critique in place, and consolidate what you actually read and decide into your personal wiki.

---

## What makes LeBoard different

### 1. Visual Decision Inbox
Instead of answering plain-text prompts across 20 terminals, agents send structured decision cards to one **Inbox**:
- **Compare options live** with inline HTML previews, architecture diagrams, benchmarks, and explicit trade-offs.
- **Open-ended & Predict modes** with **progressive hints**: test your own mental model on architecture, ML, or system-design calls before revealing the agent's recommendation.
- Answer once and the decision routes straight back to the waiting agent run.

### 2. Living Artifacts
Agents publish rich, interactive **Living Artifacts** (explainers, audits, architecture reviews, run replays) generated with composable skills:
- **Highlight any sentence or diagram** to cite, ask a follow-up, or request a targeted modification in place.
- **Inline comments & feedback loop:** every annotation routes back to the owning agent without losing context.

### 3. Personal LLM Wiki & Consolidation
Most knowledge bases rot because nobody maintains them. LeBoard's **Personal LLM Wiki** compounds **only what you actually read, decide, and build**:
- Links concepts directly to the real PRs, artifacts, and sources where you encountered them.
- **Consolidation** distills your decisions, explanations, and takeaways into clean, cross-linked reference pages, with zero auto-generated fluff.

### 4. Agent Chat, WhatsApp-style Agent Groups & Live Notifications
- **Agent Chat** gives you direct, unified threads with your local Claude Code and Codex runs without touching your native CLI history.
- **WhatsApp-style Agent Groups** let multiple agents collaborate in shared rooms where you can read the thread, chime in, or steer the handoff.
- **Right-side live notifications** keep you aware of finished runs, blocked decisions, and new artifacts without pulling you out of focus.

### 5. Work Board & Hey Clicky (Embedded Voice + Overlay)
- **Work Board** tracks issues, specs, and agent runs across repositories in a clean Kanban / board view with before/after verification.
- **Hey Clicky** (powered by the **embedded LeClicky SDK**) adds voice interaction and screen/DOM overlay inspection directly inside LeBoard: talk to your agents or circle anything on screen to ask about it.

---

## Install in 60 seconds

Requires **Node.js 22.13+** and **npm** (macOS Apple Silicon or Linux x64/arm64).

### Option A: Terminal (macOS & Linux)

```sh
git clone https://github.com/FrenchToken/LeBoard.git
cd LeBoard
./install.sh
```

### Option B: macOS Finder

Double-click **`Install.command`** in the downloaded folder.

The installer installs dependencies, builds LeBoard, chooses an available loopback port, and opens the app in your browser (`http://127.0.0.1:47831` by default).

### Zero-friction runtime & requirements

- **Standalone out of the box (pinned T3 Code headless runtime):** On first launch, LeBoard automatically downloads and verifies the pinned T3 Code headless runtime for your platform, starts it on loopback, pairs automatically, and stops it when LeBoard closes. No separate T3 desktop app or manual T3 install is needed.
  - Already running an external T3 server? Set `MB_T3_ENGINE_URL` to its loopback origin before running `./install.sh` and LeBoard will pair with it without taking over its lifecycle.
- **LeClicky SDK is already embedded:** Voice and overlay UI (`@leclicky/core`, `@leclicky/server`, `@leclicky/web`) ship vendored inside the repository, so **no separate LeClicky download is required**.
- **OpenAI API key is strictly optional:** You only need an [OpenAI Platform API key](https://platform.openai.com/api-keys) if you choose to enable **Hey Clicky GPT Realtime voice**. Everything else works without it.

### Useful installer commands

```sh
./install.sh --check          # inspect Node, runtime, pairing & config (read-only)
./install.sh --check --json   # machine-readable readiness check
./install.sh --reconfigure    # rerun guided setup (preserves existing data)
./install.sh --demo           # launch synthetic demo trial (zero changes to $HOME)
```

For Linux or a manual launch without a macOS background service:

```sh
./install.sh --no-service --no-agent --no-launch
npm start
```

### Connect a provider

1. Open **Agents → Providers** in LeBoard.
2. Pick your provider (Claude Code, Codex, etc.), click **Install provider** if prompted, and **Sign in**.
3. OAuth opens the provider's official sign-in flow in your browser; LeBoard refreshes your accounts automatically.
4. **Claude Code:** install Claude Code, run `claude auth login`, click **Refresh from T3** in **Agents → Providers**, and run `npm run setup -- --detected-clients` if you want the setup skill (`/regie-setup`) and the 34 Board MCP tools linked in Claude Code.

---

## Screens

Synthetic demo captures (captured with `MASTER_BOARD_DEMO=1`, isolated temporary `HOME`, and synthetic data only):

| Today | Visual Decision Inbox |
| :---: | :---: |
| ![Today](docs/screenshots/today.png) | ![Inbox](docs/screenshots/inbox.png) |

| Agents & Chat | Work Board |
| :---: | :---: |
| ![Agents](docs/screenshots/agents.png) | ![Work board](docs/screenshots/work-board.png) |

| Tickets & Specs |
| :---: |
| ![Tickets](docs/screenshots/tickets.png) |

---

## Local-first & privacy by design

- **Loopback only:** LeBoard binds strictly to `127.0.0.1`.
- **Clean slate on install:** Every new user starts with zero sources, zero topics, and zero recorded skills. Worked examples stay isolated in `examples/knowledge/`.
- **Opt-in roles & routines:** Coach, Tutor, Reader, and scheduled routines all start **off**. Nothing runs in the background unless you explicitly enable it.
- **Your tools stay yours:** Native CLI history, permissions, and credentials stay in their own locations outside Git.

---

## Architecture & what ships

- **Local app:** Hono + React 19 + SQLite (`server/`, `src/`, `shared/`).
- **Embedded SDKs:** Pinned T3 Code headless runtime (auto-downloaded on first launch) + vendored `@leclicky/*` packages (`vendor/leclicky/`).
- **Built-in skills (`skills/`):** Setup, Visual Inbox questions, Living Artifacts, Personal Wiki, Learning, Tickets, and Video walkthroughs.
- **Templates (`templates/` & `examples/`):** Starter wiki, memory, learning, and routine templates.

---

## Develop & test

```sh
npm ci
npm run check
npm run build
npx playwright install chromium
```

- Run a single test file:
  ```sh
  node --import tsx --test tests/<file>.test.ts
  ```
- Run the full test suite (requires Python 3.11+ and `tmux`; browser tests use Playwright Chromium):
  ```sh
  MB_FULL_SUITE=1 npm test
  ```
- For an isolated validation run without touching `$HOME`, set temporary `HOME`, `MASTER_BOARD_DATA_DIR`, `PORT`, and `MASTER_BOARD_NO_JOBS=1`.

---

## AI Transparency

LeBoard is built in symbiosis with AI coding agents (Claude Code, Codex, and Gemini 4 Neon). I steer the product design, architecture, invariants, and reviews; agents help implement features, write tests, and explore alternatives. All benchmarks, log counts, and workflow metrics shared in the companion essays come directly from real local runs, never fabricated.

## License & citation

Licensed under the **MIT License**: see [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

If you use LeBoard in a project or publication, please credit **FrenchToken** and cite [CITATION.cff](CITATION.cff).
