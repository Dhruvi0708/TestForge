FROM node:24-bookworm
WORKDIR /app
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/playwright
COPY package.json package-lock.json ./
RUN npm ci && npx playwright install --with-deps chromium firefox webkit
COPY . .
RUN npm run build && mkdir -p /app/data && chown node:node /app/data
USER node
EXPOSE 3470
CMD ["node", "src/server.mjs"]
