# Put Social Agent online

## Option A: Render (easiest)
1. Upload this folder to a private GitHub repository.
2. On render.com choose New, then Blueprint, and select the repository. It reads `render.yaml`.
3. Fill in the two questions: `BASE_URL` (your Render address, for example https://social-agent.onrender.com) and `APP_PASSWORD` (your password).
4. Open the address, log in, then click **Settings and keys**.

## Option B: Any server (VPS) with Docker
    docker build -t social-agent .
    docker run -d --restart always -p 3000:3000 -v agentdata:/data \
      -e BASE_URL=https://yourdomain.com -e APP_PASSWORD=choose-a-password social-agent
Put Caddy or Nginx in front of it for https. Set the upload size limit to at least 2 GB.

## After it is online (important)
- **Google:** in Google Cloud Console, Credentials, add the redirect URI `https://YOUR-ADDRESS/auth/callback`. Then open OAuth consent screen and press **Publish app** (In production). If you stay in "Testing", Google logs you out of YouTube every 7 days.
- **Facebook:** in your Meta app, Facebook Login settings, add `https://YOUR-ADDRESS/auth/facebook/callback`.
- **Instagram:** no ngrok needed, your https address is used automatically.
- Open the site, log in, then **Settings and keys**: paste your keys and connect each account.

## Notes
- Keep the server always on. Scheduled posts are sent by the running server, so a host that sleeps will miss them.
- Keep the disk. It holds your connected accounts, posts and videos.
- Uploaded videos are kept in the data folder. Delete old ones to save space.
