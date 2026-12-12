# Nightly pg_dump to a separate R2 bucket. pg_dump must be at least the server's version
# (Neon runs Postgres 18).
FROM postgres:18-bookworm
# Current rclone: Debian's 1.60 gets intermittent 501s from R2.
ARG TARGETARCH
ARG RCLONE_VERSION=current
RUN apt-get update && apt-get install -y --no-install-recommends curl unzip ca-certificates tzdata \
 && curl -fsSL -o /tmp/rclone.zip "https://downloads.rclone.org/rclone-${RCLONE_VERSION}-linux-${TARGETARCH:-amd64}.zip" \
 && unzip -j /tmp/rclone.zip '*/rclone' -d /usr/local/bin && chmod +x /usr/local/bin/rclone \
 && rm /tmp/rclone.zip && apt-get purge -y curl unzip && apt-get autoremove -y && rm -rf /var/lib/apt/lists/*
COPY backup.sh /usr/local/bin/backup.sh
RUN chmod +x /usr/local/bin/backup.sh
USER postgres
ENTRYPOINT ["/usr/local/bin/backup.sh"]
CMD ["loop"]
