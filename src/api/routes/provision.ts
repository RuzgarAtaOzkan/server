'use strict';

// MODULES
import { Readable } from 'node:stream';

// INTERFACES
import { Document } from 'mongodb';
import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { services_i } from 'interfaces/api';
import { options_i } from 'interfaces/loaders';

// CONFIG
import config from '../../config';

function bind_provision_routes(
  server: FastifyInstance,
  services: services_i,
  options: options_i,
): FastifyInstance {
  const routes = [
    {
      method: 'GET',
      url: config.endpoint_provisions,
      handler: async function (request: any, reply: any): Promise<void> {
        const credentials: any = { ...request.query };

        try {
          const provision: Document | null =
            await services.provision.get_provision(credentials);

          reply.send(provision);
        } catch (err: any) {
          reply.status(422).send(err);
        }
      },
    },
    {
      method: 'POST',
      url: config.endpoint_provisions,
      handler: async function (request: any, reply: any): Promise<void> {
        const credentials = {
          name: request.body.name,
          email: request.body.email,
          phone: request.body.phone,
          city: request.body.city,
          district: request.body.district,
          address: request.body.address,
          zip: request.body.zip,
          basket: request.body.basket,
          currency: request.body.currency,
          ip: request.ip,
        };

        try {
          const provision: Document =
            await services.provision.create_provision(credentials);

          reply.send(provision);
        } catch (err: unknown) {
          reply.status(422).send(err);
        }
      },
    },

    // webhook endpoint for stripe
    {
      method: 'POST',
      url: config.endpoint_provisions_payments,
      preParsing: async function (
        request: any,
        reply: any,
        payload: any,
      ): Promise<Readable> {
        const chunks: Uint8Array[] = [];

        // add the incoming chunk to chunks as Uint8Array type
        for await (const chunk of payload) {
          if (chunk instanceof Uint8Array) {
            chunks.push(chunk);
            continue;
          }

          chunks.push(new Uint8Array(chunk));
        }

        // concatenate the buffer array and encode it into utf-8
        request.rawbody = Buffer.concat(chunks).toString('utf-8');

        return Readable.from(request.rawbody);
      },
      handler: async function (request: any, reply: any): Promise<void> {
        const credentials = {
          signature: request.headers['stripe-signature'],
          body: request.body,
          rawbody: request.rawbody,
        };

        try {
          const result: Document | null =
            await services.provision.create_order(credentials);

          reply.send(result);
        } catch (err: any) {
          reply.status(422).send(err);
        }
      },
    },
  ];

  for (let i: number = 0; i < routes.length; i++) {
    server.route(routes[i]);
  }

  return server;
}

export default bind_provision_routes;
