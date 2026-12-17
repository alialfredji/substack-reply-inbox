# Deployment

The production app runs as the `substack-reply-inbox` Compose project behind the home server Caddy and Cloudflare Tunnel route at `https://substack-reply.alfredji.com`. It uses the external `personal-server-edge` network and does not publish a host port.

Server-only configuration lives in `../../secrets/apps/substack-reply-inbox.env`; start from `.env.example` and generate a unique session secret. SQLite data is stored in the named `substack-reply-inbox-data` volume. The `backup` Compose profile creates checksum-backed SQLite backups under the platform backup directory and retains 14 days.

```sh
docker-compose config
docker-compose up -d --build app
docker-compose --profile ops run --rm backup
```

The raw `substack.sid` value remains in the user's browser storage. It is transmitted only for Substack reads and is never persisted by the app server.
