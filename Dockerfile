FROM node:26-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:26-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
# Dokku reads app.json from the workdir.
COPY app.json ./
COPY core/ core/
COPY server/ server/
COPY --from=build /app/dist/ dist/
# The host mounts its own /data; this one serves a plain docker run.
RUN mkdir /data && chown 10001:10001 /data
ENV DB=/data/workout.db ORIGIN=https://workout.f1code.com
# Not GradeBee's 1001: a separate uid keeps this process off GradeBee's files.
USER 10001:10001
EXPOSE 8080
CMD ["node", "server/main.ts"]
