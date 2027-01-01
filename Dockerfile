# ---------- Stage 1: production dependencies ----------
FROM node:22-alpine AS deps
WORKDIR /app
# Copied on their own so this layer is rebuilt only when dependencies change
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# ---------- Stage 2: the image that runs ----------
FROM node:22-alpine
ENV NODE_ENV=production \
    PORT=4000
WORKDIR /app

# Files stay owned by root, so the running app can read its own code but not change it
COPY --from=deps /app/node_modules ./node_modules
COPY . .

USER node
EXPOSE 4000

# /healthz returns 503 while the database is unreachable
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4000)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"

# Same steps as `npm run start:hosted`: create or migrate the tables, then start the server.
# "exec" makes node the container's main process, so it receives SIGTERM directly and can
# shut down cleanly (npm in between would swallow the signal).
CMD ["sh", "-c", "node scripts/setup-db.js && exec node server.js"]
