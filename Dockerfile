FROM node:22-alpine

ENV NODE_ENV=production
WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY . .

# Snapshots live on a mounted volume so a redeploy mid-show does not lose scores.
ENV BUZZROOM_STATE_FILE=/data/game-state.json
ENV PORT=8080
EXPOSE 8080

CMD ["node", "server.js"]
