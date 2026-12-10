/***********************************************************************
 * Midea Fan class
 *
 * Copyright (c) 2024 Kovalovszky Patrik, https://github.com/kovapatrik
 *
 * With thanks to https://github.com/georgezhao2010/midea_ac_lan
 *
 */

import type { Logger } from 'homebridge';
import type { DeviceInfo } from '../../core/MideaConstants.js';
import MideaDevice, { type DeviceAttributeBase } from '../../core/MideaDevice.js';
import type { MessageRequest } from '../../core/MideaMessage.js';
import type { Config, DeviceConfig } from '../../platformUtils.js';
import { MAX_FAN_SPEED, MessageFAResponse, MessageQuery, MessageSet } from './MideaFAMessage.js';

const FA_MODEL_SPEED_COUNTS: Readonly<Record<string, number>> = {
  BGF10000: 12,
};

// Object that defines all attributes for air conditioner device.  Not all of
// these are useful for Homebridge/HomeKit, but we handle them anyway.
export interface FAAttributes extends DeviceAttributeBase {
  POWER: boolean;
  CHILD_LOCK: boolean;
  MODE: number;
  FAN_SPEED: number;
  OSCILLATE: boolean;
  OSCILLATION_ANGLE: number;
  OSCILLATION_MODE: number;
  TILTING_ANGLE: number;
}

export default class MideaFADevice extends MideaDevice {
  public attributes: FAAttributes;

  private readonly default_speed_count: number;
  public readonly speed_count: number;
  private setQueue: Promise<void> = Promise.resolve();

  constructor(logger: Logger, device_info: DeviceInfo, config: Config, deviceConfig: DeviceConfig) {
    super(logger, device_info, config, deviceConfig);

    this.attributes = {
      POWER: false,
      CHILD_LOCK: false,
      MODE: 0,
      FAN_SPEED: 0,
      OSCILLATE: false,
      OSCILLATION_ANGLE: 0,
      OSCILLATION_MODE: 0,
      TILTING_ANGLE: 0,
    };

    this.default_speed_count = FA_MODEL_SPEED_COUNTS[this.model] ?? 3;
    const configuredSpeedCount = deviceConfig.FA_options?.speedCount;
    this.speed_count =
      typeof configuredSpeedCount === 'number' && Number.isFinite(configuredSpeedCount)
        ? Math.max(1, Math.min(MAX_FAN_SPEED, Math.round(configuredSpeedCount)))
        : this.default_speed_count;
  }

  build_query(): MessageRequest[] {
    return [new MessageQuery(this.device_protocol_version)];
  }

  process_message(msg: Buffer) {
    const message = new MessageFAResponse(msg);
    if (this.verbose) {
      this.logger.debug(`[${this.name}] Body:\n${JSON.stringify(message.body)}`);
    }
    const changed: DeviceAttributeBase = {};
    for (const status of Object.keys(this.attributes)) {
      const value = message.get_body_attribute(status.toLowerCase());
      if (value !== undefined) {
        if (this.attributes[status] !== value) {
          // Track only those attributes that change value.  So when we send to the Homebridge /
          // HomeKit accessory we only update values that change.  First time through this
          // should be most/all attributes having initialized them to invalid values.
          this.logger.debug(`[${this.name}] Value for ${status} changed from '${this.attributes[status]}' to '${value}'`);
          changed[status] = value;
        }
        this.attributes[status] = value;
      }
    }

    // Now we update Homebridge / Homekit accessory
    if (Object.keys(changed).length > 0) {
      this.update(changed);
    } else {
      this.logger.debug(`[${this.name}] Status unchanged`);
    }
  }

  set_subtype(): void {
    this.logger.debug('No subtype for FA device');
  }

  make_message_set(): MessageSet {
    // Leave unmodified fields undefined so MessageSet uses 0x80/0x00 no-op sentinels
    // instead of overwriting POWER or OSCILLATE with stale cached MODE/OSCILLATION_MODE values.
    return new MessageSet(this.device_protocol_version, this.sub_type);
  }

  set_attribute(attributes: Partial<FAAttributes>): Promise<void> {
    const run = async () => {
      const previousAttributes = { ...this.attributes };
      const updatedAttributes: Partial<FAAttributes> = {};
      let messageToSend: MessageSet | undefined;

      try {
        const normalized: Partial<FAAttributes> = { ...attributes };
        if (normalized.FAN_SPEED !== undefined && normalized.FAN_SPEED > 0 && !this.attributes.POWER && normalized.POWER === undefined) {
          normalized.POWER = true;
        }
        if (normalized.OSCILLATE === true) {
          normalized.OSCILLATION_ANGLE ??= this.attributes.OSCILLATION_ANGLE > 0 ? this.attributes.OSCILLATION_ANGLE : 3;
          normalized.OSCILLATION_MODE ??= this.attributes.OSCILLATION_MODE > 0 ? this.attributes.OSCILLATION_MODE : 1;
        } else if (normalized.OSCILLATE === false) {
          delete normalized.OSCILLATION_ANGLE;
          delete normalized.OSCILLATION_MODE;
        }

        for (const [k, v] of Object.entries(normalized)) {
          if (v === this.attributes[k]) {
            this.logger.info(`[${this.name}] Attribute ${k} already set to ${v}`);
            continue;
          }
          this.logger.info(`[${this.name}] Set device attribute ${k} to: ${v}`);
          this.attributes[k] = v;
          updatedAttributes[k] = v;

          messageToSend ??= this.make_message_set();
          messageToSend[k.toLowerCase()] = v;
        }

        if (messageToSend !== undefined) {
          this.logger.debug(`[${this.name}] Set message SET:\n${JSON.stringify(messageToSend)}`);
          await this.build_send(messageToSend);
          this.update(updatedAttributes);
        }
      } catch (err) {
        this.attributes = previousAttributes;
        const msg = err instanceof Error ? err.stack : err;
        this.logger.debug(`[${this.name}] Error in set_attribute (${this.ip}:${this.port}):\n${msg}`);
        throw err;
      }
    };

    const next = this.setQueue.then(run, run);
    this.setQueue = next.catch(() => {});
    return next;
  }
}
