'use strict';

// MODULES
import fs from 'node:fs';
import { execSync } from 'node:child_process';
import { CronJob } from 'cron';

// INTERFACES
import { options_i, redis_settings_i } from 'interfaces/loaders';

// CONFIG
import config from '../config';

// UTILS/COMMON
import { sleep } from '../utils/common';

// exchange API is expensive, use occasionally
async function redis_update_exchange(options: options_i): Promise<void> {
  const settings: redis_settings_i = JSON.parse(
    await options.redis.GET('settings'),
  );

  const url: string =
    'https://v6.exchangerate-api.com/v6/' +
    config.ENV_API_KEY_EXCHANGE +
    '/latest/USD';

  const res = await fetch(url, {
    method: 'GET',
    headers: { Accept: 'application/json' },
  });

  if (res.ok === false) {
    const err: string = await res.text(); // close the TCP connection by consuming the body buffer
    console.warn(err);
    return;
  }

  const data: any = await res.json();

  for (const key in data.conversion_rates) {
    // lower all the fields
    settings.exchange[key.toLowerCase()] = data.conversion_rates[key];
  }

  await options.redis.SET('settings', JSON.stringify(settings));
}

async function redis_update_blockchain_prices(
  options: options_i,
): Promise<void> {
  const settings: redis_settings_i = JSON.parse(
    await options.redis.GET('settings'),
  );

  for (let i: number = 0; i < config.blockchains.length; i++) {
    const res = await fetch(config.blockchains[i].url_binance_price, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });

    if (res.ok === false) {
      const err: string = await res.text();
      console.warn(err);
      return;
    }

    const data: any = await res.json();

    settings.blockchains[i].price = Number(data.price);

    await sleep(1000);
  }

  await options.redis.SET('settings', JSON.stringify(settings));
}

// execute blockchains all wallet_scan functions (wallet_scan, wallet_scan_withdraw, wallet_scan_refund) to scan & process for incoming transactions
async function wallet_scan(options: options_i): Promise<void> {
  const wallet_scan_promises: Promise<void>[] = [];

  for (let i: number = 0; i < config.blockchains.length; i++) {
    wallet_scan_promises.push(config.blockchains[i].wallet_scan(options));

    /*
    wallet_scan_promises.push(
      config.blockchains[i].wallet_scan_withdraw(options)
    );

    wallet_scan_promises.push(
      config.blockchains[i].wallet_scan_refund(options)
    );  
    */
  }

  await Promise.all(wallet_scan_promises);
}

// execute collected socket clients send function from options to prevent connection drops
function socket_ping(options: options_i): void {
  for (let i: number = 0; i < options.sockets.length; i++) {
    if (options.sockets[i].readyState !== WebSocket.OPEN) {
      continue;
    }

    options.sockets[i].send(
      JSON.stringify({
        jsonrpc: '2.0',
        method: 'ping',
        id: 1,
      }),
    );
  }
}

async function mongodb_backup(
  path: string = '/var/backups/' + config.ENV_DB_NAME,
): Promise<void> {
  if (fs.existsSync(path) === false) {
    fs.mkdirSync(path);
  }

  // name of the incoming backup folder (2025-04-01)
  const name: string = new Date().toISOString().split('T')[0];

  // previous backups
  const backups: string[] = fs.readdirSync(path);

  // sort by date
  for (let i: number = 0; i < backups.length; i++) {
    for (let j: number = 0; j < backups.length; j++) {
      if (backups[j + 1] === undefined) {
        continue;
      }

      const directory: boolean = fs
        .statSync(path + '/' + backups[j])
        .isDirectory();

      const directory_next: boolean = fs
        .statSync(path + '/' + backups[j + 1])
        .isDirectory();

      if (directory === false || directory_next === false) {
        continue;
      }

      if (
        new Date(backups[j]).toString() === 'Invalid Date' ||
        new Date(backups[j + 1]).toString() === 'Invalid Date'
      ) {
        continue;
      }

      const current: number = new Date(backups[j]).valueOf();
      const next: number = new Date(backups[j + 1]).valueOf();

      const current_name: string = backups[j];
      const next_name: string = backups[j + 1];

      if (current < next) {
        backups[j] = next_name;
        backups[j + 1] = current_name;
      }
    }
  }

  // remove backups older then 1 month
  const limit: number = 30;
  let limit_ctr: number = 0;

  for (let i: number = 0; i < backups.length; i++) {
    const directory: boolean = fs
      .statSync(path + '/' + backups[i])
      .isDirectory();

    if (directory === false) {
      continue;
    }

    if (new Date(backups[i]).toString() === 'Invalid Date') {
      continue;
    }

    if (limit_ctr >= limit) {
      fs.rmSync(path + '/' + backups[i], {
        recursive: true,
        force: true,
      });

      continue;
    }

    limit_ctr++;
  }

  // mongodump terminal command
  const command: string = `mongodump --db=${config.ENV_DB_NAME} --out=${
    path + '/' + name
  }`;

  // execute with node child process
  const stdout = execSync(command);

  // copy files from /var/backups/iksirbaz/2025-04-01/iksirbaz => /var/backups/iksirbaz/2025-04-01
  const files: string[] = fs.readdirSync(
    path + '/' + name + '/' + config.ENV_DB_NAME,
  );

  for (let i: number = 0; i < files.length; i++) {
    const source: string =
      path + '/' + name + '/' + config.ENV_DB_NAME + '/' + files[i];

    const destination: string = path + '/' + name + '/' + files[i];

    fs.copyFileSync(source, destination);
  }

  fs.rmSync(path + '/' + name + '/' + config.ENV_DB_NAME, {
    recursive: true,
    force: true,
  });
}

export async function load_cron(options: options_i) {
  let resolve: Function = function (code: number) {};

  const cron = {
    jobs: new Array(5), // we currently have 5 jobs
    open: function (): void {
      resolve = function () {};

      for (let i: number = 0; i < this.jobs.length; i++) {
        this.jobs[i].start();
      }
    },
    close: function (): Promise<void> {
      for (let i: number = 0; i < this.jobs.length; i++) {
        this.jobs[i].stop();
      }

      return new Promise((res: Function): void => {
        for (let i: number = 0; i < this.jobs.length; i++) {
          if (this.jobs[i].finished === false) {
            resolve = res;
            return;
          }
        }

        res();
      });
    },
  };

  // every 9 seconds
  cron.jobs[0] = new CronJob('*/9 * * * * *', async function (): Promise<void> {
    // a cron job locks the redis so it will prevent other
    // duplicate cron jobs to execut if a user decides to
    // execute parallel servers (this project) running next to each other
    // that will only work if you have only single source of redis server

    // even if the redis doesn't delete our key at the right time
    // because of the active deletion logic of the expired keys
    // the moment we hit new SET, it will trigger "lazy expiration"
    const redis_lock: string | null = await options.redis.SET(
      'cron-lock-0',
      '1',
      {
        NX: true,
        EX: 9,
      },
    );

    // atomic redis cron lock
    if (redis_lock === null) {
      return;
    }

    cron.jobs[0].finished = false;

    // anyhting inside the Promise.all() are the jobs
    await Promise.all([wallet_scan(options), socket_ping(options)]);

    cron.jobs[0].finished = true;

    for (let i: number = 0; i < cron.jobs.length; i++) {
      if (cron.jobs[i].finished === false) {
        return;
      }
    }

    resolve(0);
  });

  // every 59 seconds
  cron.jobs[1] = new CronJob('59 * * * * *', async function (): Promise<void> {
    const redis_lock: string | null = await options.redis.SET(
      'cron-lock-1',
      '1',
      {
        NX: true,
        EX: 59,
      },
    );

    // atomic redis cron lock
    if (redis_lock === null) {
      return;
    }

    cron.jobs[1].finished = false;

    await Promise.all([redis_update_blockchain_prices(options)]);

    cron.jobs[1].finished = true;

    for (let i: number = 0; i < cron.jobs.length; i++) {
      if (cron.jobs[i].finished === false) {
        return;
      }
    }

    resolve(0);
  });

  // every hour
  cron.jobs[2] = new CronJob('00 59 * * * *', async function (): Promise<void> {
    const redis_lock: string | null = await options.redis.SET(
      'cron-lock-2',
      '1',
      {
        NX: true,
        EX: config.time_one_hour_ms / 1000,
      },
    );

    // atomic redis cron lock
    if (redis_lock === null) {
      return;
    }

    cron.jobs[2].finished = false;

    await Promise.all([]);

    cron.jobs[2].finished = true;

    for (let i: number = 0; i < cron.jobs.length; i++) {
      if (cron.jobs[i].finished === false) {
        return;
      }
    }

    resolve(0);
  });

  // every midnight (UTC)
  cron.jobs[3] = new CronJob(
    '00 00 00 * * *',
    async function (): Promise<void> {
      const redis_lock: string | null = await options.redis.SET(
        'cron-lock-3',
        '1',
        {
          NX: true,
          EX: config.time_one_day_ms / 1000,
        },
      );

      // atomic redis cron lock
      if (redis_lock === null) {
        return;
      }

      cron.jobs[3].finished = false;

      await Promise.all([mongodb_backup()]);

      cron.jobs[3].finished = true;

      for (let i: number = 0; i < cron.jobs.length; i++) {
        if (cron.jobs[i].finished === false) {
          return;
        }
      }

      resolve(0);
    },
  );

  // every month (first day at 00:00)
  cron.jobs[4] = new CronJob(
    '00 00 00 1 * *',
    async function (): Promise<void> {
      const redis_lock: string | null = await options.redis.SET(
        'cron-lock-4',
        '1',
        {
          NX: true,
          EX: (config.time_one_day_ms * 30) / 1000,
        },
      );

      // atomic redis cron lock
      if (redis_lock === null) {
        return;
      }

      cron.jobs[4].finished = false;

      await Promise.all([redis_update_exchange(options)]);

      cron.jobs[4].finished = true;

      for (let i: number = 0; i < cron.jobs.length; i++) {
        if (cron.jobs[i].finished === false) {
          return;
        }
      }

      resolve(0);
    },
  );

  // redis_update_exchange(options);
  await redis_update_blockchain_prices(options);
  await wallet_scan(options);

  socket_ping(options);

  for (let i: number = 0; i < cron.jobs.length; i++) {
    cron.jobs[i].finished = true;
    cron.jobs[i].start();
  }

  return cron;
}

export default load_cron;
