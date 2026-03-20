# Command Center — Deployment Guide
# ~15 minutes from zero to live

━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
STEP 1 — Get your Anthropic API key
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

1. Go to https://console.anthropic.com
2. Click "API Keys" in the left sidebar
3. Create a new key → copy it
4. Save it — you'll paste it into Vercel in Step 4


━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
STEP 2 — Create Google OAuth credentials
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

1. Go to https://console.cloud.google.com
2. Create a new project: top-left dropdown → New Project → name it "Command Center"
3. In the left menu: APIs & Services → OAuth consent screen
   - Choose "External"
   - App name: "Command Center"
   - User support email: your email
   - Developer contact: your email
   - Save and continue (skip Scopes, skip Test users)
4. APIs & Services → Credentials → + Create Credentials → OAuth Client ID
   - Application type: Web application
   - Name: "Command Center Web"
   - Authorised redirect URIs: leave BLANK for now (you'll add it after Vercel deploy)
   - Click Create → copy the Client ID and Client Secret


━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
STEP 3 — Deploy to Vercel
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

Option A — Drag and drop (easiest, no Git needed):
1. Go to https://vercel.com → sign up with GitHub (free)
2. From the dashboard: Add New → Project → "Deploy from file upload" (or use CLI below)

Option B — Vercel CLI (recommended):
1. Install: npm install -g vercel
2. In this folder, run: vercel
3. Follow the prompts (link to your account, new project, default settings)
4. Note the deployment URL shown at the end: https://your-project.vercel.app


━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
STEP 4 — Add environment variables in Vercel
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

1. In Vercel dashboard: your project → Settings → Environment Variables
2. Add each of these:

   Key                    Value
   ───────────────────────────────────────────────────────
   ANTHROPIC_API_KEY      sk-ant-... (from Step 1)
   GOOGLE_CLIENT_ID       ...apps.googleusercontent.com
   GOOGLE_CLIENT_SECRET   GOCSPX-...
   ALLOWED_EMAIL          your@gmail.com
   JWT_SECRET             (any 32+ char random string)

3. Click Save → then Deployments → Redeploy (to pick up the new variables)


━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
STEP 5 — Add the redirect URI back to Google
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

Now that you have your Vercel URL:

1. Go back to https://console.cloud.google.com
2. APIs & Services → Credentials → click your OAuth Client
3. Under "Authorised redirect URIs" → Add URI:
   https://YOUR-PROJECT.vercel.app/api/auth?action=callback
4. Save


━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
STEP 6 — Open your dashboard
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

1. Go to https://YOUR-PROJECT.vercel.app
2. Click "Continue with Google"
3. Sign in with the email you set in ALLOWED_EMAIL
4. You're in ✓

Bookmark the URL — works on laptop, tablet, phone, any browser.


━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
TROUBLESHOOTING
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

"This account is not authorised"
→ Check ALLOWED_EMAIL exactly matches your Google account email (case-insensitive but no typos)

"Sign-in failed / oauth_failed"
→ Double-check the redirect URI in Google Cloud Console matches exactly, including the ?action=callback

"API errors in the dashboard"
→ Check ANTHROPIC_API_KEY is correct and has credits at console.anthropic.com

Vercel function logs:
→ Vercel dashboard → your project → Deployments → click latest → Functions tab


━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
COST ESTIMATE
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

Vercel:     Free tier (hobby plan) — easily sufficient for personal use
Anthropic:  ~$0.003 per dashboard load with AI features (Sonnet pricing)
            ~$0.09/day if you refresh 30 times — very low cost
Google:     Free (OAuth is always free for personal use)

Total: effectively free to run.
