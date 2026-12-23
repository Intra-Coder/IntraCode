# A clean machine: systemd as the first process, PostgreSQL 18, Git and Bun.
FROM ubuntu:26.04
RUN apt-get update -q && apt-get install -yq --no-install-recommends \
  systemd systemd-sysv dbus dbus-user-session libpam-systemd \
  postgresql-18 git curl ca-certificates jq lsof procps \
  && rm -rf /var/lib/apt/lists/*
# The package picks another port when the build host already uses this one.
RUN sed -i 's/^port = .*/port = 5432/' /etc/postgresql/18/main/postgresql.conf
COPY bun /usr/local/bin/bun
RUN useradd --uid 2000 --create-home --shell /bin/bash ana
# The host may still use cgroup v1, which this systemd refuses.
CMD ["sh", "-c", "mount -t cgroup2 none /mnt && umount -R /mnt /sys/fs/cgroup; mount -t cgroup2 none /sys/fs/cgroup; exec /sbin/init"]
