FROM oven/bun:1.4.5
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production --ignore-scripts \
    && mkdir -p /data && chown bun:bun /data && chmod 700 /data
COPY src/ ./src/
COPY drizzle/ ./drizzle/
ENV MOMO_HOST=0.0.0.0 MOMO_PORT=8787 MOMO_DB_PATH=/data/momo.sqlite
USER bun
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD ["bun", "-e", "process.exit((await fetch('http://127.0.0.1:8787/healthz')).ok?0:1)"]
CMD ["bun", "--no-env-file", "src/serve.ts"]
