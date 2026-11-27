'use strict';

// INTERFACES
import { Document, InsertOneResult, ObjectId, UpdateResult } from 'mongodb';
import { options_i, redis_settings_i } from 'interfaces/loaders';

// CONFIG
import config from '../config';

// UTILS/SERVICES
import {
  provision_validator_init,
  provision_create_doc,
  order_create_doc,
} from '../utils/services';

class service_provision_init {
  private readonly options: options_i;
  private readonly validator: provision_validator_init;

  constructor(options: options_i) {
    this.options = options;
    this.validator = new provision_validator_init(options);
  }

  async get_provision(credentials: any): Promise<Document | null> {
    await this.validator.get_provision(credentials);

    const provision: Document | null = await this.options.db.provisions.findOne(
      { _id: ObjectId.createFromHexString(credentials._id) },
    );

    return provision;
  }

  async create_provision(credentials: any): Promise<any> {
    // basket products
    const products: Document[] =
      await this.validator.create_provision(credentials);

    const settings: redis_settings_i = JSON.parse(
      await this.options.redis.GET('settings'),
    );

    // exchange values
    const exchange: number = settings.exchange[credentials.currency];

    // send the data to stripe' API

    const doc: Document = provision_create_doc(credentials);
    const insert: InsertOneResult =
      await this.options.db.provisions.insertOne(doc);
    doc._id = insert.insertedId.toString().toLowerCase();

    // products[] and basket[] arrays will guarantee array allignment with the products they set

    let params: URLSearchParams = new URLSearchParams();
    for (let i: number = 0; i < credentials.basket.length; i++) {
      // price of the product against the exchange value
      // transformed for stripe API
      const price: number = Math.round(products[i].price * exchange) * 100;

      params.append('mode', 'payment');

      params.append('billing_address_collection', 'required');
      params.append('shipping_address_collection[allowed_countries][0]', 'TR');

      params.append('success_url', config.ENV_URL_UI);
      params.append('cancel_url', config.ENV_URL_UI);

      params.append('metadata[provision_id]', doc._id);

      params.append(
        'line_items[' + i + '][price_data][currency]',
        credentials.currency,
      );

      params.append(
        'line_items[' + i + '][quantity]',
        credentials.basket[i].quantity,
      );

      params.append(
        'line_items[' + i + '][price_data][unit_amount]',
        price.toString(),
      );

      params.append(
        'line_items[' + i + '][price_data][product_data][name]',
        products[i].name,
      );

      params.append(
        'line_items[' + i + '][price_data][product_data][description]',
        products[i].description,
      );

      params.append(
        'line_items[' + i + '][price_data][product_data][images][0]',
        JSON.parse(products[i].img)[0],
      );
    }

    const res = await fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + config.ENV_API_KEY_STRIPE,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: params,
    });

    if (res.ok === false) {
      await Promise.all([
        res.text(),
        this.options.db.provisions.deleteOne({ _id: insert.insertedId }),
      ]);

      return;
    }

    const data: any = await res.json();

    this.options.db.provisions.updateOne(
      { _id: insert.insertedId },
      { $set: { stripe_id: data.id } },
    );

    return data;
  }

  async create_order(credentials: any): Promise<Document | null> {
    const provision: Document = await this.validator.create_order(credentials);

    // we parse the basket in validator
    // provision.basket = JSON.parse(provision.basket);

    for (let i: number = 0; i < provision.basket.length; i++) {
      const product_update: UpdateResult =
        await this.options.db.products.updateOne(
          {
            _id: ObjectId.createFromHexString(provision.basket[i]._id),
            quantity: { $gte: provision.basket[i].quantity },
          },
          { $inc: { quantity: -provision.basket[i].quantity } },
        );

      if (product_update.modifiedCount === 0) {
        for (let j: number = 0; j < i; j++) {
          this.options.db.products.updateOne(
            {
              _id: ObjectId.createFromHexString(provision.basket[j]._id),
            },
            { $inc: { quantity: provision.basket[j].quantity } },
          );
        }

        // TODO: refund process, inform user there was an error updating the product stocks

        return null;
      }
    }

    const order: Document = order_create_doc(provision);

    const order_insert: InsertOneResult =
      await this.options.db.orders.insertOne(order);

    order._id = order_insert.insertedId;

    this.options.db.provisions.deleteOne({ _id: provision._id });

    // TODO: inform user that their order has been placed by email

    return order;
  }
}

export default service_provision_init;
