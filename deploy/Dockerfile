FROM node:22-alpine
RUN apk add --no-cache ffmpeg libstdc++
WORKDIR /opt/videobot
COPY package.json ./
RUN apk add --no-cache --virtual .mtproto-build python3 make g++ \
 && npm install --omit=dev --ignore-scripts --no-audit --no-fund \
 && npm_config_nodedir=/usr/local npm rebuild better-sqlite3 --build-from-source \
 && apk del .mtproto-build
# Offline native SDK smoke: no bot login or network call.
RUN node --input-type=module -e "import Database from 'better-sqlite3'; import {TelegramClient,BotKeyboard,InputMedia,thtml} from '@mtcute/node'; const db=new Database(':memory:'); db.prepare('select 1').get(); db.close(); if(typeof TelegramClient!=='function'||typeof BotKeyboard.inline!=='function'||typeof InputMedia.animation!=='function'||typeof thtml!=='function') process.exit(1)"
COPY --chown=node:node src ./src
COPY --chown=node:node owner ./owner
COPY --chown=node:node sql ./sql
COPY --chown=node:node web ./web
USER node
CMD ["node","src/runtime/main.mjs"]
