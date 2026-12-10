# Example: run the Rust gateway in Kubernetes or Docker Compose

This page has two ready-to-edit files for the experimental Rust gateway (`zn start`): a set of Kubernetes objects and a Docker Compose file. Both run the container as the unprivileged user, with a read-only root filesystem, a folder for the data, the API key kept out of the file, and a health check. Every name, address and value in them is made up.

The gateway is not released and no image is published: you build the image yourself from the root `Dockerfile` ([Running in Docker](../rust-core.md#running-in-docker)). `npx zn-gate`, `pip install zn-gate` and the agent plugin do not start it. To protect an agent, use `zn-gate`. The examples below are for someone who builds and runs the gateway as a service.

## What the gateway needs

These facts come from the `Dockerfile` and from [Running in Docker](../rust-core.md#running-in-docker). Both files below follow from them.

- **A user that is not root.** The image runs as user and group `65532`.
- **Standard input stays open.** `zn start` reads requests on stdin and exits when it closes, so the container needs stdin open (`stdin: true` in Kubernetes, `stdin_open: true` in Compose).
- **The data folder is `/data`.** It is the working directory. The database, the generated keys, the vector memory and the signed policies are all written there, and `zn.json` is read from it.
- **A second folder for the neural model.** The model is cached in `/home/nonroot`. With a read-only root filesystem it needs a writable folder, or the gateway falls back to rules only.
- **The bind address is set in `zn.json`.** It listens on `127.0.0.1` by default, which no other pod or published port can reach. The files below set `0.0.0.0`, the address inside the container.
- **The key comes from `ZN_API_KEY`.** Without it the gateway makes a random key and writes it inside the container, where it is lost on restart.

## The health check

The image has no shell and no `curl`, so the probe has to be the binary itself: `zn healthcheck` connects to the address and port in the configuration, sends no API key, and exits `0` when the server answers with an HTTP status line (a `401` counts) and `1` otherwise. It reads the same `/data/zn.json` and `ZN_PORT` as `zn start`, and it needs no write access. Both files use it.

Your build must include this command. Run `docker run --rm zn healthcheck`: if it prints an error about an unknown command, your source is older. Then, in Kubernetes, replace the `exec` probe by the `tcpSocket` probe shown in a comment in the file (it only proves that the port accepts connections), and in Compose remove the `healthcheck` block.

## Kubernetes

Build the image, push it to a registry your cluster can pull from, and replace `registry.example.com/zn:local` in the file. Then create the namespace and the key. The key goes into a Secret that you create from the command line, so it is never written in a file:

```bash
kubectl create namespace zn
kubectl -n zn create secret generic zn-api-key --from-literal=ZN_API_KEY='paste-your-key-here'
```

Save this as `zn-gateway.yaml`. It holds the configuration, a volume for the data, the Deployment, a Service and a NetworkPolicy that lets only pods of the namespace `agents` connect:

```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: zn-config
  namespace: zn
data:
  zn.json: |
    {"server":{"bind_address":"0.0.0.0"}}
---
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: zn-data
  namespace: zn
spec:
  accessModes: ["ReadWriteOnce"]
  resources:
    requests:
      storage: 2Gi
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: zn-gateway
  namespace: zn
  labels:
    app: zn-gateway
spec:
  replicas: 1
  strategy:
    type: Recreate
  selector:
    matchLabels:
      app: zn-gateway
  template:
    metadata:
      labels:
        app: zn-gateway
    spec:
      automountServiceAccountToken: false
      securityContext:
        runAsNonRoot: true
        runAsUser: 65532
        runAsGroup: 65532
        fsGroup: 65532
        seccompProfile:
          type: RuntimeDefault
      containers:
        - name: gateway
          image: registry.example.com/zn:local
          args: ["start"]
          stdin: true
          ports:
            - name: http
              containerPort: 9090
          env:
            - name: ZN_API_KEY
              valueFrom:
                secretKeyRef:
                  name: zn-api-key
                  key: ZN_API_KEY
          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            capabilities:
              drop: ["ALL"]
          readinessProbe:
            exec:
              command: ["/zn", "healthcheck"]
            periodSeconds: 10
            timeoutSeconds: 5
          livenessProbe:
            exec:
              command: ["/zn", "healthcheck"]
            initialDelaySeconds: 20
            periodSeconds: 30
            timeoutSeconds: 5
            failureThreshold: 3
          # If your build has no "zn healthcheck", use this in both probes instead:
          #   tcpSocket:
          #     port: http
          resources:
            requests:
              cpu: 100m
              memory: 256Mi
            limits:
              memory: 1Gi
          volumeMounts:
            - name: data
              mountPath: /data
            - name: config
              mountPath: /data/zn.json
              subPath: zn.json
              readOnly: true
            - name: home
              mountPath: /home/nonroot
      volumes:
        - name: data
          persistentVolumeClaim:
            claimName: zn-data
        - name: config
          configMap:
            name: zn-config
        - name: home
          emptyDir: {}
---
apiVersion: v1
kind: Service
metadata:
  name: zn-gateway
  namespace: zn
spec:
  selector:
    app: zn-gateway
  ports:
    - name: http
      port: 9090
      targetPort: http
---
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: zn-gateway-from-agents
  namespace: zn
spec:
  podSelector:
    matchLabels:
      app: zn-gateway
  policyTypes:
    - Ingress
  ingress:
    - from:
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: agents
      ports:
        - protocol: TCP
          port: 9090
```

Apply it and wait for the pod:

```bash
kubectl apply -f zn-gateway.yaml
kubectl -n zn rollout status deployment/zn-gateway
```

What the file does, and why:

- **One replica, strategy `Recreate`.** The audit database is a SQLite file on a volume that one pod can use at a time, so two copies of the gateway cannot share it. `Recreate` stops the old pod before it starts the new one, so a rollout never has two pods on the same file.
- **Non-root, read-only root.** The pod runs as `65532` and cannot gain privileges. Nothing is written outside `/data` and `/home/nonroot`. `fsGroup` makes the volume writable by that user.
- **The data volume** is a `PersistentVolumeClaim` mounted on `/data`, so the database and keys survive a restart. `zn.json` from the ConfigMap is mounted over `/data/zn.json` and is read-only. A file mounted with `subPath` is not updated when you edit the ConfigMap: restart the pod after a change (`kubectl -n zn rollout restart deployment/zn-gateway`).
- **The model folder** `/home/nonroot` is an `emptyDir`, so the model is downloaded again when the pod is replaced. Use a second claim if that matters to you.
- **The probes** run `/zn healthcheck` inside the container. Readiness decides whether the Service sends traffic; liveness restarts the container after three failed checks.
- **The NetworkPolicy** allows connections to port 9090 only from pods in the namespace named `agents`. Change that name to your own. A NetworkPolicy has an effect only when your cluster's network plugin enforces it, and it limits connections to the gateway, not the connections the gateway makes. A call still needs the API key: the policy and the key are two separate barriers, and one does not replace the other.

To call the gateway from a pod in the `agents` namespace, send the key in `X-API-Key`:

```bash
curl -fsS -H "X-API-Key: $ZN_API_KEY" http://zn-gateway.zn.svc.cluster.local:9090/api/v1/health
```

To remove it: `kubectl delete -f zn-gateway.yaml`, then `kubectl -n zn delete secret zn-api-key`, and delete the namespace if nothing else is in it. Deleting the file's objects deletes the volume claim, and with most storage classes the data with it: stop the gateway and copy the data folder first.

## Docker Compose

Save this as `compose.yaml` next to the `Dockerfile` of the source, and save the configuration as `zn.json` in the same folder:

```bash
echo '{"server":{"bind_address":"0.0.0.0"}}' > zn.json
```

```yaml
services:
  zn-gateway:
    build: .
    image: zn:local
    command: ["start"]
    stdin_open: true
    user: "65532:65532"
    read_only: true
    cap_drop:
      - ALL
    security_opt:
      - no-new-privileges:true
    ports:
      - "127.0.0.1:9090:9090"
    environment:
      ZN_API_KEY: ${ZN_API_KEY:?set ZN_API_KEY before you start}
    volumes:
      - zn-data:/data
      - ./zn.json:/data/zn.json:ro
    tmpfs:
      - /home/nonroot:uid=65532,gid=65532
    healthcheck:
      test: ["CMD", "/zn", "healthcheck"]
      interval: 30s
      timeout: 5s
      start_period: 20s
      retries: 3
    restart: unless-stopped

volumes:
  zn-data:
```

Start it with the key in your shell, not in the file:

```bash
export ZN_API_KEY='paste-your-key-here'
docker compose up -d --build
docker compose ps
```

`docker compose ps` shows `healthy` once the check passes. The port is published on this machine's loopback only (`127.0.0.1:9090`); leave out `127.0.0.1:` and every machine that can reach the host can reach the gateway. The named volume `zn-data` keeps the data: `docker compose down` keeps it, and `docker compose down -v` deletes it. If you use a folder of the host instead of the named volume, it must be writable by user 65532.

## What was run

Here is what was checked, and what was not. Neither file was started: no cluster and no container runtime was available for this page, so nothing here shows that the gateway runs under these settings.

- **The Kubernetes objects** were checked with kubeconform 0.8.0 against the strict Kubernetes 1.32 schemas: all five objects are valid, and a copy with a misspelled field and a wrong type was rejected. They were not applied to a cluster, so the probes, the volume mounts, the Secret and the NetworkPolicy were not exercised. `kubectl --dry-run=client` was not used because it needs a reachable cluster.
- **The Compose file** was checked with `docker compose config` (Compose 5.8.1, which does not need a Docker engine for this command): it was accepted with `ZN_API_KEY` set, refused with "set ZN_API_KEY before you start" when the variable was missing, and a misspelled option was rejected. `docker compose up` was not run, so the build, the read-only root, the tmpfs and the health check were not exercised.
- **`zn healthcheck`** was not run for this page. Its behaviour is described from its source and its unit tests, which are not run here either.
- **Stdin in Kubernetes.** `stdin: true` is the Kubernetes way to keep the container's input open. It matches what the `docker run -i` form of the page needs, and it was not seen working in a pod. If the pod exits at once and its log shows the gateway stopping, check this first.

If you run these files, `kubectl -n zn get pods` should show the pod `Running` and `1/1` ready, and the `curl` command above should print `OK`.

## More

- [Running in Docker](../rust-core.md#running-in-docker): the `docker run` form of the same setup
- [Management API authentication](../rust-core.md#management-api-authentication): how keys and tokens work
