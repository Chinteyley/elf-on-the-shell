# The elf's workbench: just enough to patch a Node repo and talk to GitHub.
# OpenClaw's filesystem bridge needs /bin/sh, sleep, python3 and GNU stat/readlink/find.
FROM node:24-bookworm-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 git curl ca-certificates jq gh procps \
 && rm -rf /var/lib/apt/lists/*

# OpenShell runs the workload as the image's non-root `sandbox` user with /sandbox as HOME.
RUN userdel -r node \
 && useradd -m -u 1000 -U -d /sandbox -s /bin/bash sandbox \
 && chmod 700 /sandbox

COPY elf-pr /usr/local/bin/elf-pr
RUN chmod 755 /usr/local/bin/elf-pr

USER sandbox
WORKDIR /sandbox
