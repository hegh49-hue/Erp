# Works unchanged on Railway (Dockerfile deploy) or on a factory-network machine
# (docker build -t erp-central . && docker run -p 4100:4100 --env-file .env erp-central).
FROM node:20-slim
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install --omit=dev
COPY . .
ENV PORT=4100
EXPOSE 4100
CMD ["npm", "start"]
