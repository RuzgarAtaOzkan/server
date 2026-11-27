'use strict';

// MODULES
import nodemailer, { Transporter } from 'nodemailer';

// INTERFACES
import { FastifyInstance } from 'fastify';
import { MongoClient } from 'mongodb';
import { RedisClientType } from 'redis';
import { options_i } from 'interfaces/loaders';

// CONFIG
import config from '../config';

// LOADERS
import load_redis from './redis';
import load_mongodb from './mongodb';
import load_socket from './socket';
import load_cron from './cron';
import load_fastify from './fastify';

// UTILS/COMMON
import { freeze } from '../utils/common';

// the project execution tree consists of 5 main components:
//
// 1: Redis (redis-server) service running on the machine
// 2: MongoDB (mongod) service running on the machine
// 3: WebSocket clients to communicate with blockchain data
// 4: Cron jobs
// 5: Fastify server
export async function init(args: string = ''): Promise<void> {
  // deep freeze the config object
  freeze(config);

  if (config.ENV_API_KEY_CAPTCHA) {
    // verify the email service credentials
    const transporter: Transporter = nodemailer.createTransport({
      //service: 'Gmail',
      host: config.ENV_EMAIL_HOST,
      port: 465,
      secure: true,
      auth: {
        user: config.ENV_EMAIL_USERNAME,
        pass: config.ENV_EMAIL_PASSWORD,
      },
    });

    await transporter.verify();
  }

  // global pointer* object of the system for dependency injections, you will carry that object throughout the whole program
  const options: options_i = {
    db: null, // MongoClient instance
    redis: null, // Redis client instance
    sockets: [], // blockchain client sockets
  };

  const redis: RedisClientType = await load_redis(options);
  console.info(
    '[  \x1b[32mOK\x1b[0m  ] \x1b[1mRedis client connected and configured\x1b[0m (' +
      config.ENV_REDIS_URL +
      ')',
  );

  // configure mongodb
  const mongodb: MongoClient = await load_mongodb(options);
  console.info(
    '[  \x1b[32mOK\x1b[0m  ] \x1b[1mMongoDB client connected and configured\x1b[0m (' +
      config.ENV_DB_URL +
      ')',
  );

  await load_socket(options);
  console.info(
    `[  \x1b[32mOK\x1b[0m  ] \x1b[1mWebSocket clients initialized and configured\x1b[0m`,
  );

  // then initialize cron jobs and bind routes to fastify with the given configured mongodb object; options.db or options.db
  const cron = await load_cron(options);
  console.info('[  \x1b[32mOK\x1b[0m  ] \x1b[1mCron jobs initialized\x1b[0m');

  // we get the mongo client to pass in the fastify application loader to use in the routes
  // load the Fastify App with the configured mongo client.
  const server: FastifyInstance = await load_fastify(options);
  console.info(
    '[  \x1b[32mOK\x1b[0m  ] \x1b[1mFastify server configured and initialized\x1b[0m (http://' +
      config.ENV_HOST +
      ':' +
      config.ENV_PORT +
      ')',
  );

  // IMPORTANT: stop accepting new requests and wait for the ongoing ones to finish before exiting the process. Super important for the scenarios such as: systemctl restart iksirbaz-api, otherwise the user's requests, mongodb writes, redis processes can cut in halfway which is a nightmare

  process.on('SIGTERM', async function (): Promise<void> {
    // wait for the users to finish their requests (db writes, other async)
    await Promise.all([server.close(), cron.close()]);
    await Promise.all([mongodb.close(), redis.quit()]);

    process.exit(0);
  });

  process.on('SIGINT', async function (): Promise<void> {
    // wait for the users to finish their requests (db writes, other async)
    await Promise.all([server.close(), cron.close()]);
    await Promise.all([mongodb.close(), redis.quit()]);

    process.exit(0);
  });
}

export default init;
