# 退職金シミュレーター

正本は [`docs/REQUIREMENTS.md`](docs/REQUIREMENTS.md)（v0.6）。
実装のやり方は [`AGENTS.md`](AGENTS.md)。

計算エンジンは `src/engine` の純関数です。ブラウザでもサーバーでも同じ結果になります。

## 動かし方

```bash
npm install
npm test
npm run dev
```

検証:

```bash
npm run typecheck
npm run lint
npm test
npm run build
npx playwright install chromium
npm run test:e2e
```

ローカルの保存先は `data/local.db`（libSQL）。本番（Vercel）はリモートの `TURSO_DATABASE_URL`（`libsql://...`）と `TURSO_AUTH_TOKEN` が必須です。スキーマ適用は起動時と `npm run db:migrate` です。認証は `AUTH_PROVIDER=none` のままです。

相談は Vertex AI の Gemini を呼びます。API キーは使いません。Vercel の OIDC トークンを GCP の Workload Identity 連携でサービスアカウントのトークンに替えて呼びます。必要な環境変数は `GCP_PROJECT_ID`・`GCP_PROJECT_NUMBER`・`GCP_SERVICE_ACCOUNT_EMAIL`・`GCP_WORKLOAD_IDENTITY_POOL_ID`・`GCP_WORKLOAD_IDENTITY_POOL_PROVIDER_ID`・`GCP_VERTEX_LOCATION` です。どれかが無いと、チャットに「相談の準備ができていません」と出ます（503）。GCP 側の信頼設定は本番環境（Production）だけを通すので、Preview とローカルでは相談は動きません。失敗の理由は、サーバーのログに HTTP ステータスと Google のエラーとして出ます。トークンと会話の中身はログに出しません。会話は保存しません。
