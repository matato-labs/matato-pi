# Decisions API

Open **Settings → Decisions**. OpenAI is selected by default. If Voice already has an OpenAI key, you do not need to enter it again. Saving or replacing the key changes it for both features. Select **Off** to stop decision requests without deleting the Voice key.

Each request sends the question and options to the selected provider. Provider charges can apply. The service returns a choice. It does not execute the selected action.

## Request a decision

Bots can call `mcp__matato__decide` with `question` and `options`. For API clients, send `POST /api/decisions` with `Content-Type: application/json` to the private Matato Pi server.

```json
{
  "question": "Which category fits a train ticket?",
  "options": ["Travel", "Food", "Housing"]
}
```

A successful response contains one of the original options:

```json
{ "choice": "Travel" }
```

Provide a nonblank question of up to 16,000 characters and 2–50 nonblank options of up to 500 characters each. Options must be distinct after trimming spaces. Invalid inputs return 422. A disabled provider or unavailable key returns 503. Provider errors and invalid answers return 502. A timeout returns 504. The service admits four concurrent requests and returns 429 when busy.

## Configure a provider

`GET /api/decisions/settings` returns the selected `provider` and the available `providers`. Each entry includes an `id`, `label`, and `keyName`, but no secret value. Use `PUT /api/decisions/settings` with `{"provider":"openai"}` to select OpenAI or `{"provider":null}` to disable decisions.

To set the shared key, use the existing `PUT /api/ui/secrets/OPENAI_API_KEY` endpoint with a JSON `value` field. Send `If-None-Match: *` to prevent accidental replacement. A 412 response means the key already exists.

## Use the service in TypeScript

Backend consumers can depend on `Decisions` from `src/domain/decisions/index.ts` and call `decisions.decide({ question, options }, signal)`. UI callers can use `api.decide({ question, options })`.

To add a provider, implement `DecisionProvider` under `src/providers/<provider>/decisions.ts` and register it in `src/server/runtime.ts`. Supply provider metadata and return the zero-based option index from `choose`. The service reads the credential for each request and checks the index before returning the choice.
