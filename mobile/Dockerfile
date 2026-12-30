# Mobile backend container.
# The Expo/React Native client is built and shipped separately via EAS;
# this image only runs the Node/Express API in mobile/server.

FROM node:20-alpine

WORKDIR /app

COPY package*.json ./

RUN npm ci --include=optional || npm install --include=optional

COPY tsconfig*.json ./
COPY server ./server
# Shared client utils imported by the server
COPY src/utils/trainLine.ts ./src/utils/trainLine.ts
COPY src/utils/lastMetersInput.ts ./src/utils/lastMetersInput.ts
COPY src/utils/lastMetersSensors.ts ./src/utils/lastMetersSensors.ts
COPY src/utils/lastMetersSafety.ts ./src/utils/lastMetersSafety.ts
COPY src/utils/mobileLastMetersGuidance.ts ./src/utils/mobileLastMetersGuidance.ts
COPY src/utils/entranceGuidance.ts ./src/utils/entranceGuidance.ts
COPY src/utils/turnInstruction.ts ./src/utils/turnInstruction.ts
COPY src/utils/lastMetersProgress.ts ./src/utils/lastMetersProgress.ts

EXPOSE 8000

CMD ["npm", "run", "serve"]
