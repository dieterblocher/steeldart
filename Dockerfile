FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY public ./public
COPY LICENSE ./
COPY docs/anleitung/pdf ./docs/anleitung/pdf
ENV NODE_ENV=production PORT=8080 DATA_DIR=/data
# Version fürs Admin und /healthz: docker build --build-arg GIT_SHA=$(git rev-parse --short HEAD) --build-arg GIT_DATE=$(git log -1 --format=%cs) .
ARG GIT_SHA=dev
ARG GIT_DATE=
ENV APP_VERSION=$GIT_SHA APP_DATE=$GIT_DATE
# Angaben für ghcr.io (Paketseite zeigt description bzw. das README des verknüpften GitHub-Repos)
LABEL org.opencontainers.image.title="Steeldart-Turnier" \
      org.opencontainers.image.description="Turnierverwaltung für Steeldart-Laienturniere: Vorrunde, Champions/Rising Stars Finale, Scoring-Tablet pro Board, Live-Seite, Infoscreen. Ohne Abhängigkeiten, Daten in /data." \
      org.opencontainers.image.source="https://github.com/dieterblocher/steeldart" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.authors="Dieter Blocher" \
      org.opencontainers.image.vendor="SpVgg Leidringen" \
      org.opencontainers.image.revision=$GIT_SHA \
      org.opencontainers.image.created=$GIT_DATE
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null || exit 1
CMD ["node", "src/server.js"]
