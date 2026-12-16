FROM node:24-alpine
WORKDIR /app
ENV CI=true
RUN npm install -g @pnpm/exe@13.0.0-alpha.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
CMD ["node", "server.js"]
