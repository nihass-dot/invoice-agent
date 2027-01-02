# The nightly backup and its restore (spec 011). `docker build -t approval-desk-backup jobs/backup`
# pg_dump must be at least as new as the database: PostgreSQL 17, as in supabase/config.jsonc.
FROM postgres:17.12-bookworm@sha256:b05ed042e6779f57c6a9b67eb475035c254a7ac8b6dfb1280491aa5bd83da3b8 AS tools
ARG TARGETARCH
ARG AGE=v1.4.0
ARG RCLONE=v1.76.1
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl unzip
WORKDIR /tools
RUN set -eu; \
    case "$TARGETARCH" in \
      amd64) age_sum=63d2f666efd5456eff86c956449ecb322f2b6eb6c5a5af4714ebb318650867cd; \
             rclone_sum=76e009a1d5d9325eeec3f9e0f6140c48f7b06a8cc66cec4d8ce8f1024ffa6c31 ;; \
      arm64) age_sum=2d6f8a8c3eb30f365103993601a71fce71e57eeccf6a4c43c42192f899eab436; \
             rclone_sum=3eef4b7ed3f71f9d8c37ab63939caafb35f61441819bb91c53b4ce5c1181c698 ;; \
      *) echo "no tools for $TARGETARCH" >&2; exit 1 ;; \
    esac; \
    curl -fsSL --retry 3 -o age.tar.gz "https://github.com/FiloSottile/age/releases/download/$AGE/age-$AGE-linux-$TARGETARCH.tar.gz"; \
    curl -fsSL --retry 3 -o rclone.zip "https://github.com/rclone/rclone/releases/download/$RCLONE/rclone-$RCLONE-linux-$TARGETARCH.zip"; \
    echo "$age_sum  age.tar.gz" | sha256sum --check; \
    echo "$rclone_sum  rclone.zip" | sha256sum --check; \
    mkdir bin; \
    tar -xzf age.tar.gz -C bin --strip-components=1 age/age age/age-keygen; \
    unzip -j rclone.zip '*/rclone' -d bin; \
    chmod 755 bin/*

FROM postgres:17.12-bookworm@sha256:b05ed042e6779f57c6a9b67eb475035c254a7ac8b6dfb1280491aa5bd83da3b8
COPY --from=tools /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=tools /tools/bin/ /usr/local/bin/
# Into a folder that exists: one that COPY makes gets the same 644, and nobody but root can open files in it.
COPY --chmod=644 lib.sh /usr/local/lib/backup-lib.sh
COPY --chmod=755 backup.sh /usr/local/bin/backup
COPY --chmod=755 restore.sh /usr/local/bin/restore
# The base image declares a data folder and a server. Nothing of it runs here.
USER postgres
WORKDIR /tmp
ENTRYPOINT []
CMD ["backup"]
