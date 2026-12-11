/***********************************************************************
 * Midea Air Conditioner Device class
 *
 * Copyright (c) 2023 Kovalovszky Patrik, https://github.com/kovapatrik
 *
 * With thanks to https://github.com/georgezhao2010/midea_ac_lan
 *
 */
import type { Logger } from 'homebridge';
import type { DeviceInfo } from '../../core/MideaConstants.js';
import type { MessageRequest } from '../../core/MideaMessage.js';
import MideaDevice, { type DeviceAttributeBase } from '../../core/MideaDevice.js';
import { ACMode, type Config, type DeviceConfig, SwingAngle } from '../../platformUtils.js';
import {
  MessageACResponse,
  MessageCapabilitiesAdditionalQuery,
  MessageCapabilitiesQuery,
  MessageGeneralSet,
  MessageGroupZeroQuery,
  MessageHumidityQuery,
  MessageNewProtocolQuery,
  MessageNewProtocolSet,
  MessagePowerQuery,
  MessageQuery,
  MessageSubProtocolQuery,
  MessageSubProtocolSet,
  MessageSwitchDisplay,
} from './MideaACMessage.js';

export const AUTO_FAN_SPEED = 102;

// Object that defines all attributes for air conditioner device.  Not all of
// these are useful for Homebridge/HomeKit, but we handle them anyway.
export interface ACAttributes extends DeviceAttributeBase {
  PROMPT_TONE: boolean;
  POWER: boolean | undefined;
  // OFF, AUTO, COOL, DRY, HEAT, FAN_ONLY
  MODE: ACMode;
  TARGET_TEMPERATURE: number;
  FAN_SPEED: number;
  SWING_VERTICAL: boolean | undefined;
  SWING_HORIZONTAL: boolean | undefined;
  DRY: boolean;
  AUX_HEATING: boolean;
  BOOST_MODE: boolean;
  SMART_EYE: boolean;
  SLEEP_MODE: boolean;
  FROST_PROTECT: boolean;
  COMFORT_MODE: boolean;
  ECO_MODE: boolean;
  NATURAL_WIND: boolean;
  TEMP_FAHRENHEIT: boolean;
  SCREEN_DISPLAY: boolean | undefined;
  SCREEN_DISPLAY_ALTERNATE: boolean;
  FULL_DUST: boolean;
  INDOOR_TEMPERATURE?: number;
  OUTDOOR_TEMPERATURE?: number;
  INDIRECT_WIND: boolean;
  INDOOR_HUMIDITY: number | undefined;
  BREEZELESS: boolean;
  TOTAL_ENERGY_CONSUMPTION?: number;
  TOTAL_OPERATING_CONSUMPTION?: number;
  CURRENT_ENERGY_CONSUMPTION?: number;
  REALTIME_POWER?: number;
  ELECTRIFY_TIME?: number;
  TOTAL_OPERATING_TIME?: number;
  CURRENT_OPERATING_TIME?: number;
  FRESH_AIR_POWER: boolean;
  FRESH_AIR_FAN_SPEED: number;
  FRESH_AIR_MODE?: string;
  FRESH_AIR_1: boolean;
  FRESH_AIR_2: boolean;
  // Horizontal swing angle
  WIND_SWING_LR_ANGLE: number;
  // Vertical swing angle
  WIND_SWING_UD_ANGLE: number;
  OUT_SILENT?: boolean;
  ANION: boolean;
  RATE_SELECT?: number; // GEAR
  SELF_CLEAN?: boolean;
}

export default class MideaACDevice extends MideaDevice {
  readonly FRESH_AIR_FAN_SPEEDS = {
    0: 'Off',
    20: 'Silent',
    40: 'Low',
    60: 'Medium',
    80: 'High',
    100: 'Full',
  };

  readonly FRESH_AIR_FAN_SPEEDS_REVERSE = {
    100: 'Full',
    80: 'High',
    60: 'Medium',
    40: 'Low',
    20: 'Silent',
    0: 'Off',
  };

  readonly FAN_RELATED_MODES = ['BOOST_MODE', 'SLEEP_MODE', 'FROST_PROTECT', 'COMFORT_MODE', 'ECO_MODE'];

  public attributes: ACAttributes;

  private fresh_air_version?: number;
  private used_subprotocol = false;
  private capabilities_queried = false;
  private bb_sn8_flag = false;
  private bb_timer = false;
  private readonly power_analysis_method: number;

  private alternate_switch_display = false;
  private supports_rate_select = false;
  private last_fan_speed = AUTO_FAN_SPEED; // default to Auto

  private defaultFahrenheit: boolean;
  private defaultScreenOff: boolean;

  /*********************************************************************
   * Constructor initializes all the attributes.  We set some to invalid
   * values so that they are detected as "changed" on the first status
   * refresh... and passed back to the Homebridge/HomeKit accessory callback
   * function to set their initial values.
   */
  constructor(logger: Logger, device_info: DeviceInfo, config: Config, deviceConfig: DeviceConfig) {
    super(logger, device_info, config, deviceConfig);
    this.attributes = {
      PROMPT_TONE: false,
      POWER: undefined,
      MODE: ACMode.OFF,
      TARGET_TEMPERATURE: 0,
      FAN_SPEED: 0,
      SWING_VERTICAL: undefined, // invalid
      WIND_SWING_UD_ANGLE: 0,
      SWING_HORIZONTAL: undefined, // invalid
      WIND_SWING_LR_ANGLE: 0,
      DRY: false,
      AUX_HEATING: false,
      BOOST_MODE: false,
      SMART_EYE: false,
      SLEEP_MODE: false,
      FROST_PROTECT: false,
      COMFORT_MODE: false,
      ECO_MODE: false,
      NATURAL_WIND: false,
      TEMP_FAHRENHEIT: false,
      SCREEN_DISPLAY: undefined, // invalid
      SCREEN_DISPLAY_ALTERNATE: false,
      FULL_DUST: false,
      INDOOR_TEMPERATURE: undefined, // invalid
      OUTDOOR_TEMPERATURE: undefined, // invalid
      INDIRECT_WIND: false,
      INDOOR_HUMIDITY: undefined, // invalid
      BREEZELESS: false,
      TOTAL_ENERGY_CONSUMPTION: undefined,
      TOTAL_OPERATING_CONSUMPTION: undefined,
      CURRENT_ENERGY_CONSUMPTION: undefined,
      REALTIME_POWER: 0,
      ELECTRIFY_POWER: 0,
      FRESH_AIR_POWER: false,
      FRESH_AIR_FAN_SPEED: 0,
      FRESH_AIR_MODE: undefined, // invalid
      FRESH_AIR_1: false,
      FRESH_AIR_2: false,
      SELF_CLEAN: undefined,
      RATE_SELECT: undefined,
      ANION: false,
      OUT_SILENT: undefined,
    };

    this.defaultFahrenheit = deviceConfig.AC_options.fahrenheit;
    this.defaultScreenOff = deviceConfig.AC_options.screenOff;
    this.power_analysis_method = deviceConfig.AC_options.powerAnalysisMethod;
  }

  build_query() {
    if (this.used_subprotocol) {
      return [
        new MessageSubProtocolQuery(this.device_protocol_version, 0x10),
        new MessageSubProtocolQuery(this.device_protocol_version, 0x11),
        new MessageSubProtocolQuery(this.device_protocol_version, 0x30),
      ];
    }
    const queries = [
      new MessageQuery(this.device_protocol_version),
      new MessageNewProtocolQuery(this.device_protocol_version, this.alternate_switch_display, this.supports_rate_select),
      new MessagePowerQuery(this.device_protocol_version),
      new MessageHumidityQuery(this.device_protocol_version),
      new MessageGroupZeroQuery(this.device_protocol_version),
    ];
    if (!this.capabilities_queried) {
      queries.push(new MessageCapabilitiesQuery(this.device_protocol_version));
      queries.push(new MessageCapabilitiesAdditionalQuery(this.device_protocol_version));
      this.capabilities_queried = true;
    }
    return queries;
  }

  process_message(msg: Buffer) {
    const message = new MessageACResponse(msg, this.power_analysis_method);
    if (this.verbose) {
      this.logger.debug(`[${this.name}] Body:\n${JSON.stringify(message.body)}`);
    }
    const changed: DeviceAttributeBase = {};
    const b5Electricity = message.get_body_attribute('b5_electricity');
    if (b5Electricity !== undefined) {
      // A nonzero B5 electricity value is the number of supported rate-select levels.
      this.supports_rate_select = b5Electricity > 0;
    }
    let has_fresh_air = false;
    if (message.used_subprotocol) {
      this.used_subprotocol = true;
      if (message.get_body_attribute('sn8_flag')) {
        this.bb_sn8_flag = message.get_body_attribute('sn8_flag');
      }
      if (message.get_body_attribute('timer')) {
        this.bb_timer = message.get_body_attribute('timer');
      }
    }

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
        if (status === 'FRESH_AIR_POWER') {
          has_fresh_air = true;
        }
      }
    }

    // Following attributes do not have equivalents in Homebridge / Homekit accessory so
    // there is no need to track whether anything has changed.
    if (has_fresh_air) {
      if (this.attributes.FRESH_AIR_POWER) {
        for (const [k, v] of Object.entries(this.FRESH_AIR_FAN_SPEEDS_REVERSE)) {
          if (this.attributes.FRESH_AIR_FAN_SPEED > Number.parseInt(k)) {
            break;
          }
          this.attributes.FRESH_AIR_MODE = v;
        }
      } else {
        this.attributes.FRESH_AIR_MODE = 'Off';
      }
    }

    if (!this.attributes.POWER || this.attributes.SWING_VERTICAL) {
      this.attributes.INDIRECT_WIND = false;
    }
    if (this.attributes.FRESH_AIR_1) {
      this.fresh_air_version = 1;
    } else if (this.attributes.FRESH_AIR_2) {
      this.fresh_air_version = 2;
    }

    // Now we update Homebridge / Homekit accessory
    if (Object.keys(changed).length > 0) {
      this.update(changed);
    } else {
      this.logger.debug(`[${this.name}] Status unchanged`);
    }
  }

  make_message_set() {
    const message = new MessageGeneralSet(this.device_protocol_version);
    message.power = !!this.attributes.POWER; // force to boolean
    message.prompt_tone = this.attributes.PROMPT_TONE;
    message.mode = this.attributes.MODE;
    message.target_temperature = this.attributes.TARGET_TEMPERATURE;
    message.fan_speed = this.attributes.FAN_SPEED;
    message.swing_vertical = !!this.attributes.SWING_VERTICAL; // force to boolean
    message.swing_horizontal = !!this.attributes.SWING_HORIZONTAL; // force to boolean
    message.boost_mode = this.attributes.BOOST_MODE;
    message.smart_eye = this.attributes.SMART_EYE;
    message.dry = this.attributes.DRY;
    message.eco_mode = this.attributes.ECO_MODE;
    message.aux_heating = this.attributes.AUX_HEATING;
    message.sleep_mode = this.attributes.SLEEP_MODE;
    message.natural_wind = this.attributes.NATURAL_WIND;
    message.temp_fahrenheit = this.attributes.TEMP_FAHRENHEIT;
    message.frost_protect = this.attributes.FROST_PROTECT;
    message.comfort_mode = this.attributes.COMFORT_MODE;
    message.anion = this.attributes.ANION;
    return message;
  }

  make_subprotocol_message_set() {
    const message = new MessageSubProtocolSet(this.device_protocol_version);
    message.power = !!this.attributes.POWER; // force to boolean
    message.prompt_tone = this.attributes.PROMPT_TONE;
    message.aux_heating = this.attributes.AUX_HEATING;
    message.mode = this.attributes.MODE;
    message.target_temperature = this.attributes.TARGET_TEMPERATURE;
    message.fan_speed = this.attributes.FAN_SPEED;
    message.boost_mode = this.attributes.BOOST_MODE;
    message.dry = this.attributes.DRY;
    message.eco_mode = this.attributes.ECO_MODE;
    message.sleep_mode = this.attributes.SLEEP_MODE;
    message.sn8_flag = this.bb_sn8_flag;
    message.timer = this.bb_timer;
    return message;
  }

  make_message_unique_set(): MessageGeneralSet | MessageSubProtocolSet {
    return this.used_subprotocol ? this.make_subprotocol_message_set() : this.make_message_set();
  }

  async set_attribute(attributes: Partial<ACAttributes>) {
    const previousAttributes = { ...this.attributes };
    const previousLastFanSpeed = this.last_fan_speed;
    const messageToSend: {
      GENERAL: MessageGeneralSet | MessageSubProtocolSet | undefined;
      NEW_PROTOCOL: MessageNewProtocolSet | undefined;
      SWITCH_DISPLAY: MessageSwitchDisplay | undefined;
    } = {
      GENERAL: undefined,
      NEW_PROTOCOL: undefined,
      SWITCH_DISPLAY: undefined,
    };

    try {
      for (const [k, v] of Object.entries(attributes)) {
        // not sensor data
        if (
          ![
            'INDOOR_TEMPERATURE',
            'OUTDOOR_TEMPERATURE',
            'INDOOR_HUMIDITY',
            'FULL_DUST',
            'TOTAL_ENERGY_CONSUMPTION',
            'CURRENT_ENERGY_CONSUMPTION',
            'REALTIME_POWER',
          ].includes(k)
        ) {
          if (v === this.attributes[k]) {
            this.logger.info(`[${this.name}] Attribute ${k} already set to ${v}`);
            continue;
          }
          this.logger.info(`[${this.name}] Set device attribute ${k} to: ${v}`);
          this.attributes[k] = v;

          if (k === 'PROMPT_TONE') {
            this.attributes.PROMPT_TONE = !!v;
          } else if (k === 'SCREEN_DISPLAY') {
            // if (this.attributes.SCREEN_DISPLAY_NEW)
            if (this.alternate_switch_display) {
              messageToSend.NEW_PROTOCOL ??= new MessageNewProtocolSet(this.device_protocol_version);
              messageToSend.NEW_PROTOCOL.screen_display = !!v;
              messageToSend.NEW_PROTOCOL.prompt_tone = this.attributes.PROMPT_TONE;
            } else {
              messageToSend.SWITCH_DISPLAY ??= new MessageSwitchDisplay(this.device_protocol_version);
            }
          } else if (['INDIRECT_WIND', 'BREEZELESS'].includes(k)) {
            messageToSend.NEW_PROTOCOL ??= new MessageNewProtocolSet(this.device_protocol_version);
            messageToSend.NEW_PROTOCOL[k.toLowerCase()] = !!v;
            messageToSend.NEW_PROTOCOL.prompt_tone = this.attributes.PROMPT_TONE;
          } else if (k === 'FRESH_AIR_POWER' && this.fresh_air_version !== undefined) {
            messageToSend.NEW_PROTOCOL ??= new MessageNewProtocolSet(this.device_protocol_version);
            messageToSend.NEW_PROTOCOL[this.fresh_air_version] = [!!v, this.attributes.FRESH_AIR_FAN_SPEED];
          } else if (k === 'FRESH_AIR_MODE' && this.fresh_air_version !== undefined) {
            if (Object.values(this.FRESH_AIR_FAN_SPEEDS).includes(v as string)) {
              let speed: number;
              switch (v) {
                case 'Silent':
                  speed = 20;
                  break;
                case 'Low':
                  speed = 40;
                  break;
                case 'Medium':
                  speed = 60;
                  break;
                case 'High':
                  speed = 80;
                  break;
                case 'Full':
                  speed = 100;
                  break;
                default:
                  speed = 0;
              }
              const fresh_air = speed > 0 ? [true, speed] : [false, this.attributes.FRESH_AIR_FAN_SPEED];
              messageToSend.NEW_PROTOCOL ??= new MessageNewProtocolSet(this.device_protocol_version);
              messageToSend.NEW_PROTOCOL[this.fresh_air_version] = fresh_air;
            } else if (!v) {
              messageToSend.NEW_PROTOCOL ??= new MessageNewProtocolSet(this.device_protocol_version);
              messageToSend.NEW_PROTOCOL[this.fresh_air_version] = [false, this.attributes.FRESH_AIR_FAN_SPEED];
            }
          } else if (k === 'FRESH_AIR_FAN_SPEED' && this.fresh_air_version !== undefined) {
            const value = v as number;
            const fresh_air = value > 0 ? [true, value] : [false, this.attributes.FRESH_AIR_FAN_SPEED];
            messageToSend.NEW_PROTOCOL ??= new MessageNewProtocolSet(this.device_protocol_version);
            messageToSend.NEW_PROTOCOL[this.fresh_air_version] = fresh_air;
          } else if (k === 'FAN_SPEED') {
            messageToSend.GENERAL ??= this.make_message_unique_set();
            this.set_fan_speed(v as number, messageToSend.GENERAL);
          } else if (this.FAN_RELATED_MODES.includes(k)) {
            messageToSend.GENERAL ??= this.make_message_unique_set();
            this.set_fan_related_mode(k, v as boolean, messageToSend.GENERAL);
          } else {
            messageToSend.GENERAL ??= this.make_message_unique_set();
            messageToSend.GENERAL[k.toLowerCase()] = v;
            if (k === 'POWER' && v === true && messageToSend.GENERAL instanceof MessageGeneralSet) {
              messageToSend.GENERAL.temp_fahrenheit = this.defaultFahrenheit;
              this.attributes.TEMP_FAHRENHEIT = this.defaultFahrenheit;
              if (this.defaultScreenOff) {
                messageToSend.SWITCH_DISPLAY ??= new MessageSwitchDisplay(this.device_protocol_version);
              }
            }
            if (k === 'MODE') {
              // Reset dry flag when changing mode to avoid conflicts
              // The dry flag (byte 9, bit 0x04) can block mode changes
              // when transitioning from DRY mode to other modes
              messageToSend.GENERAL.dry = false;
            }
          }
        } else {
          this.logger.debug(`[${this.name}] Tried to set ${k} to: ${v}, but it's not allowed.`);
        }
      }
      let messageSent = false;
      for (const [k, v] of Object.entries(messageToSend)) {
        if (v !== undefined) {
          this.logger.debug(`[${this.name}] Set message ${k}:\n${JSON.stringify(v)}`);
          await this.build_send(v);
          messageSent = true;
        }
      }
      if (messageSent) {
        this.update(attributes);
      }
    } catch (err) {
      this.attributes = previousAttributes;
      this.last_fan_speed = previousLastFanSpeed;
      const msg = err instanceof Error ? err.stack : err;
      this.logger.debug(`[${this.name}] Error in set_attribute (${this.ip}:${this.port}):\n${msg}`);
      throw err;
    }
  }

  set_alternate_switch_display(value: boolean) {
    this.alternate_switch_display = value;
  }

  private async apply_and_send(attributes: Partial<ACAttributes>, build_message: () => MessageRequest) {
    const previous = Object.fromEntries(
      Object.keys(attributes)
        .filter((key) => key in this.attributes)
        .map((key) => [key, this.attributes[key as keyof ACAttributes]]),
    );
    Object.assign(this.attributes, attributes);
    try {
      await this.build_send(build_message());
    } catch (err) {
      Object.assign(this.attributes, previous);
      throw err;
    }
  }

  async set_target_temperature(target_temperature: number, mode?: number) {
    this.logger.info(`[${this.name}] Set target temperature to: ${target_temperature}`);
    await this.apply_and_send(mode ? { TARGET_TEMPERATURE: target_temperature, MODE: mode, POWER: true } : { TARGET_TEMPERATURE: target_temperature }, () =>
      this.make_message_unique_set(),
    );
  }

  async set_swing(swing_horizontal: boolean, swing_vertical: boolean) {
    this.logger.info(`[${this.name}] Set swing horizontal to: ${swing_horizontal}, vertical to: ${swing_vertical}`);
    await this.apply_and_send(
      {
        SWING_HORIZONTAL: swing_horizontal,
        SWING_VERTICAL: swing_vertical,
        WIND_SWING_LR_ANGLE: 0,
        WIND_SWING_UD_ANGLE: 0,
      },
      () => this.make_message_set(),
    );
  }

  private disable_all_fan_related_modes(message: MessageGeneralSet | MessageSubProtocolSet) {
    // Check if any fan-related mode is currently active
    const anyModeActive = this.FAN_RELATED_MODES.some((mode) => this.attributes[mode]);
    if (!anyModeActive) {
      return; // No modes active, nothing to do
    }

    this.logger.debug(`[${this.name}] Disabling all fan-related modes`);

    // Disable all modes in the message
    message.sleep_mode = false;
    message.boost_mode = false;
    message.eco_mode = false;
    message.frost_protect = false;
    message.comfort_mode = false;

    // Update attributes
    this.attributes.SLEEP_MODE = false;
    this.attributes.BOOST_MODE = false;
    this.attributes.ECO_MODE = false;
    this.attributes.FROST_PROTECT = false;
    this.attributes.COMFORT_MODE = false;
  }

  async set_fan_auto(fan_auto: boolean) {
    const previousAttributes = { ...this.attributes };
    const previousLastFanSpeed = this.last_fan_speed;
    this.logger.info(`[${this.name}] Set fan auto to: ${fan_auto}`);
    const message = this.make_message_unique_set();

    this.disable_all_fan_related_modes(message);

    if (fan_auto) {
      // Save last fan speed before setting to auto
      this.last_fan_speed = this.attributes.FAN_SPEED;
    }
    const fan_speed = fan_auto ? AUTO_FAN_SPEED : this.last_fan_speed;
    message.fan_speed = fan_speed;
    this.attributes.FAN_SPEED = fan_speed;
    this.attributes.FAN_AUTO = fan_auto;
    try {
      await this.build_send(message);
    } catch (err) {
      this.attributes = previousAttributes;
      this.last_fan_speed = previousLastFanSpeed;
      throw err;
    }
  }

  set_fan_speed(fan_speed: number, message: MessageGeneralSet | MessageSubProtocolSet) {
    this.logger.info(`[${this.name}] Set fan speed to: ${fan_speed}`);

    this.disable_all_fan_related_modes(message);

    message.fan_speed = fan_speed;
    this.attributes.FAN_SPEED = fan_speed;
  }

  set_fan_related_mode(mode: string, state: boolean, message: MessageGeneralSet | MessageSubProtocolSet) {
    this.logger.info(`[${this.name}] Set ${mode} to: ${state}`);

    if (!this.FAN_RELATED_MODES.includes(mode)) {
      this.logger.error(`[${this.name}] ${mode} is not a fan-related mode`);
      return;
    }

    // enabling a mode
    if (state) {
      const anyModeActive = this.FAN_RELATED_MODES.some((m) => this.attributes[m]);

      // If enabling a mode and no mode was previously active, save current fan speed
      if (!anyModeActive) {
        this.last_fan_speed = this.attributes.FAN_SPEED;
        this.logger.debug(`[${this.name}] Saving fan speed ${this.last_fan_speed} before entering ${mode}`);
      }

      this.disable_all_fan_related_modes(message);

      message[mode.toLowerCase()] = true;
      this.attributes[mode] = true;
      return;
    }

    // disabling a mode

    message[mode.toLowerCase()] = false;
    this.attributes[mode] = false;

    const willAllModesBeOff = this.FAN_RELATED_MODES.every((m) => !this.attributes[m]);

    // restore fan speed
    if (willAllModesBeOff && this.last_fan_speed !== undefined) {
      this.logger.debug(`[${this.name}] Restoring fan speed to ${this.last_fan_speed} after exiting ${mode}`);
      message.fan_speed = this.last_fan_speed;
      this.attributes.FAN_SPEED = this.last_fan_speed;
    }
  }

  async set_swing_angle(swing_direction: SwingAngle, swing_angle: number) {
    this.logger.info(`[${this.name}] Set swing ${swing_direction} angle to: ${swing_angle}`);
    const message = new MessageNewProtocolSet(this.device_protocol_version);
    switch (swing_direction) {
      case SwingAngle.HORIZONTAL:
        message.wind_swing_lr_angle = swing_angle;
        break;
      case SwingAngle.VERTICAL:
        message.wind_swing_ud_angle = swing_angle;
        break;
    }
    message.prompt_tone = this.attributes.PROMPT_TONE;
    const angle_attribute = swing_direction === SwingAngle.HORIZONTAL ? 'WIND_SWING_LR_ANGLE' : 'WIND_SWING_UD_ANGLE';
    await this.apply_and_send({ SWING_HORIZONTAL: false, SWING_VERTICAL: false, [angle_attribute]: swing_angle }, () => message);
  }

  async set_self_clean(self_clean: boolean) {
    this.logger.info(`[${this.name}] Set self clean to: ${self_clean}`);
    const message = new MessageNewProtocolSet(this.device_protocol_version);
    message.self_clean = self_clean;
    message.prompt_tone = this.attributes.PROMPT_TONE;
    await this.apply_and_send({ SELF_CLEAN: self_clean }, () => message);
  }

  async set_rate_select(rate_select: number) {
    this.logger.info(`[${this.name}] Set rate select to: ${rate_select}`);
    const message = new MessageNewProtocolSet(this.device_protocol_version);
    message.rate_select = rate_select;
    message.prompt_tone = this.attributes.PROMPT_TONE;
    await this.apply_and_send({ RATE_SELECT: rate_select }, () => message);
  }

  async set_out_silent(out_silent: boolean) {
    this.logger.info(`[${this.name}] Set out silent to: ${out_silent}`);
    const message = new MessageNewProtocolSet(this.device_protocol_version);
    message.out_silent = out_silent;
    message.prompt_tone = this.attributes.PROMPT_TONE;
    await this.apply_and_send({ OUT_SILENT: out_silent }, () => message);
  }

  protected set_subtype(): void {
    this.logger.debug('No subtype for AC device');
  }
}
