FROM node:22-alpine
WORKDIR /app

# Chromium is used only for PDF report export (puppeteer-core drives it headlessly).
# python3/make/g++ are needed to build the better-sqlite3 native addon on Alpine/musl.
RUN apk add --no-cache chromium python3 make g++
ENV CHROMIUM_PATH=/usr/bin/chromium-browser
ENV SQLITE_PATH=/app/backend/data/erp.db

COPY backend/package*.json backend/
RUN cd backend && npm ci --omit=dev

COPY backend backend
COPY frontend frontend

WORKDIR /app/backend
EXPOSE 4000
CMD ["sh", "-c", "node scripts/migrate.js && node scripts/seed.js && node src/server.js"]
