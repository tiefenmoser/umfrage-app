FROM oven/bun:1.4.4-alpine@sha256:4cf82f5686b196504fe119db3fcd9185b191f82ece82c40680e597228ec6070a

WORKDIR /app
ENV NODE_ENV=production
COPY dist ./

EXPOSE 3000
CMD ["bun", "server.js"]
