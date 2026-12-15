# alexa-claude-skill

A private, German-language Alexa skill that lets you ask Claude questions, including web search and news.

## API key safety

The Anthropic API key is **never** stored in this repository.

- The key lives only in the hosting environment (Alexa-hosted skill or AWS Lambda) as the environment variable `ANTHROPIC_API_KEY`.
- For local testing, copy `.env.example` to `.env`. `.env` is git-ignored.
- GitHub push protection and a gitleaks scan on every push block commits that contain a key.

If a key is ever committed by accident, revoke it immediately at console.anthropic.com and create a new one; deleting the commit is not enough.

## Status

Work in progress.
