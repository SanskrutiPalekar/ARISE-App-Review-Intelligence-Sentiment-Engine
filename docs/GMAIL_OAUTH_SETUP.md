# Free Gmail OAuth2 Setup for Local n8n (3-Minute Beginner Guide)

Because n8n creates **Gmail Drafts** using Google's official Gmail API (100% free — no credit card needed), follow these exact steps once:

## Step 1 — Create a Free Google Cloud Project
1. Go to https://console.cloud.google.com/ and sign in with your Gmail account.
2. Click the project dropdown at the top-left → **New Project** → name it `App Review Analyser` → click **Create**, then select it.

## Step 2 — Enable the Gmail API
1. In the left menu, go to **APIs & Services → Library**.
2. Search for **Gmail API**, click it, and click **Enable**.

## Step 3 — Configure the OAuth Consent Screen
1. Go to **APIs & Services → OAuth consent screen** (or **Google Auth Platform → Branding / Audience**).
2. Choose **External** (for personal `@gmail.com` accounts) → click **Create**.
3. Fill in:
   - **App name:** `App Review Analyser`
   - **User support email:** your Gmail address
   - **Developer contact email:** your Gmail address
4. Under **Audience / Test Users**, click **+ Add Users** and add **your own Gmail address** (important while app is in Testing mode!).

## Step 4 — Create OAuth2 Client ID & Secret
1. Go to **APIs & Services → Credentials** → **+ Create Credentials → OAuth client ID**.
2. Application type: **Web application** (name it `Local n8n`).
3. Under **Authorized redirect URIs**, click **+ Add URI** and paste:
   ```
   http://localhost:5678/rest/oauth2-credential/callback
   ```
4. Click **Create** and copy your **Client ID** and **Client Secret**.

## Step 5 — Connect Inside Local n8n (`http://localhost:5678`)
1. Import `n8n/phase5-full-gmail-draft.workflow.json` into local n8n (deactivate older Phase 3/4 workflows so `/webhook/analyze-app-reviews` has no conflict).
2. Double-click **Gemini Free Tier Analyze** → select your existing `x-goog-api-key` Header Auth credential.
3. Double-click **Gmail: Create Draft** → under **Credential to connect with**, click **Create New Credential**:
   - Paste your **Client ID** and **Client Secret**.
   - Click **Sign in with Google** → choose your Gmail account → if Google shows "Google hasn't verified this app", click **Advanced → Go to App Review Analyser (unsafe)** (safe because *you* own this app!) → click **Continue / Allow**.
4. Save the workflow and toggle it **Active** (top-right).

## Step 6 — Verify Your Gmail Draft
Run in PowerShell (with both `node src/server.js` and `.\start-n8n.cmd` running):
```powershell
Invoke-RestMethod -Method Post -Uri http://localhost:5678/webhook/analyze-app-reviews -ContentType "application/json" -Body '{"appId":1,"maxReviewsPerStore":25,"recipientEmail":"your-email@gmail.com"}'
```
Open **Gmail → Drafts** and verify a new draft appears with:
- Subject: `[Weekly Product Pulse] Duolingo Language Lessons — ...`
- Formatted executive summary in the email body
- Both `.xlsx` (5-sheet Excel Dashboard) and `.pdf` (1-page Weekly Product Pulse) attached!
