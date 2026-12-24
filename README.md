# alexa-claude-skill

A private, German-language Alexa skill, **"Opa Assistent"**, that lets you ask Claude questions out loud, including news, weather and anything current through Claude's web search.

> "Alexa, öffne Opa Assistent" → "Wie wird das Wetter morgen in Basel?"
> "Alexa, frag Opa Assistent, was es Neues gibt."

## How it works

```
Echo ──► Alexa (speech → text) ──► AWS Lambda (this code) ──► Claude API (+ web search)
                                        ◄──── short spoken German answer ◄────
```

- `skill-package/` – the Alexa side: invocation name and voice model (`de-DE`).
- `lambda/` – the backend (Node.js 22, `ask-sdk-core`, `@anthropic-ai/sdk`).
  - `index.js` – Alexa handlers. Keeps the last 6 questions per session, so follow-ups like "und morgen?" work.
  - `claude.js` – the Claude call: German system prompt for short spoken answers, web search, refusal fallback, 6.5 s timeout.
  - `speech.js` – strips Markdown/links and escapes text for Alexa.

Alexa waits only about 8 seconds for an answer. The skill says "Moment, ich schaue nach" straight away and gives Claude 7 seconds. If that is too slow, it apologises and asks to repeat.

> Amazon stopped creating new **Alexa-hosted** skills on 8 December 2026, so this skill runs on your own **AWS Lambda** (free tier is plenty).

## API key safety

The Anthropic API key is **never** stored in this repository.

- The key lives only in the Lambda configuration as the environment variable `ANTHROPIC_API_KEY`.
- For local testing, copy `.env.example` to `.env`. `.env` is git-ignored.
- GitHub push protection and a gitleaks scan on every push block commits that contain a key.

If a key is ever committed by accident, revoke it immediately at console.anthropic.com and create a new one; deleting the commit is not enough.

## Settings (Lambda environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `ANTHROPIC_API_KEY` | – (required) | Your key from console.anthropic.com |
| `SKILL_ID` | – (recommended) | `amzn1.ask.skill...` – Lambda then answers only this skill |
| `CLAUDE_MODEL` | `claude-opus-5-5` | Use `claude-haiku-5-5` if answers often time out (faster, much cheaper) |
| `CLAUDE_EFFORT` | `low` | `low` keeps answers fast |
| `FAST_MODE` | `on` | Claude fast mode (Opus 5.5: up to 2.5x faster output, 2x price). `off` for standard speed |
| `CLAUDE_TIMEOUT_MS` | `6300` | Fast try. Must stay below Alexa's 8 s |
| `BACKGROUND_TIMEOUT_MS` | `25000` | Slow answers finish in the background; grandpa says "weiter" |
| `ANSWER_TABLE` | `opa-antworten` | DynamoDB table (partition key `pk`, String) for "weiter" |
| `TIMEZONE` / `COUNTRY` | `Europe/Vienna` / `AT` | Used for "today" and local news |
| `WEB_SEARCH` | `on` | `off` disables internet search |
| `SEARCH_TOOL` | `web_search_20250305` | Basic search (fastest). `web_search_20260318` filters results better but is slower |
| `TIMEZONE` / `COUNTRY` | `Europe/Zurich` / `CH` | Date in the prompt and local search results |

## Deploy (one time, about 20 minutes)

1. **Build the zip**: `cd lambda && npm ci --omit=dev && npm run zip` → `dist/lambda.zip`. (Every push also builds it as a GitHub Actions artifact.)
2. **Create the Lambda** in the AWS console, region **eu-west-1 (Ireland)**:
   - Create function → *Author from scratch* → name `opa-assistent`, runtime **Node.js 22.x**.
   - Code → *Upload from* → *.zip file* → `lambda.zip`.
   - Configuration → General → **Timeout 10 s**, memory 512 MB.
   - Configuration → Environment variables → add `ANTHROPIC_API_KEY` (paste the key yourself).
   - Copy the function **ARN** (top right).
3. **Create the skill** at developer.amazon.com/alexa/console/ask:
   - Create Skill → name *Opa Assistent*, locale **German (DE)**, type *Custom*, hosting *Provision your own*, template *Start from scratch*.
   - Build → Interaction Model → **JSON Editor** → paste `skill-package/interactionModels/custom/de-DE.json` → Save → **Build skill**.
   - Build → Endpoint → *AWS Lambda ARN* → paste the ARN into *Default Region* → Save. Copy the **Skill ID** shown there.
4. **Connect both sides**: in Lambda → *Add trigger* → **Alexa** (Alexa Skills Kit) → paste the Skill ID. Also add it as env var `SKILL_ID`.
5. **Test**: developer console → Test → set *Skill testing is enabled in: Development* → type "öffne opa assistent".
6. **On the Echo**: in development mode the skill works on every Echo signed in with the **same Amazon account** as the developer account. For a different account, add it as a beta tester (Distribution → Beta Test).

## Local tests

```
cd lambda && npm install && npm test
```

## Slow answers ("weiter" mode)

If Claude needs longer than about 6 seconds, Alexa says something like *"Das dauert heute ein bisserl länger. Sag einfach weiter"*. The Lambda keeps working in the background (it invokes itself asynchronously) and stores the answer in DynamoDB. Saying **"weiter"** (or "ja", "und?", "hast du es?") reads it out.

Setup once:
1. DynamoDB table `opa-antworten`, partition key `pk` (String).
2. Inline policy on the Lambda role: `dynamodb:GetItem/PutItem/DeleteItem/UpdateItem` on that table, and `lambda:InvokeFunction` on the function itself.
3. Lambda timeout 30 s (Configuration, General configuration).
4. In the interaction model: `WeiterIntent` and `AMAZON.YesIntent` (already in `de-DE.json`).
