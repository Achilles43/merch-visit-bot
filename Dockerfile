FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .
EXPOSE 3000
# Migrations run automatically on boot.
# node directly (not npm) so SIGTERM reaches the app and shutdown is clean
CMD ["node", "--import", "tsx", "src/index.ts"]
