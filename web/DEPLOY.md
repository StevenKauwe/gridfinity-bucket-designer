# Deploying to GitHub Pages

## One-time setup

1. Push the repo to your personal GitHub.
2. In repo **Settings → Pages**, set **Source** to **GitHub Actions**.
3. Push to `main`. The `.github/workflows/deploy-pages.yml` workflow will:
   - Upload the `web/` directory as the Pages artifact
   - Deploy it
4. Wait ~1 min, then visit `https://<your-username>.github.io/<repo-name>/`.

## Local preview before pushing

```bash
cd web
python3 -m http.server 8000
# open http://127.0.0.1:8000
```

## Verifying it works

1. Open the deployed URL and drag across the grid to add a bin.
2. Switch to 3D, then choose **Print files** and download them.
3. Open `/v2/`: it should forward to the main page.

All static files in `web/` are deployed. The Python app (`backend/`, `frontend/`) is not.
