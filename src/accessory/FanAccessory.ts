/***********************************************************************
 * Midea Platform Fan Accessory class
 *
 * Copyright (c) 2024 Kovalovszky Patrik, https://github.com/kovapatrik
 *
 * Based on https://github.com/homebridge/homebridge-plugin-template
 *
 * An instance of this class is created for each accessory the platform registers.
 *
 */
import type { CharacteristicValue, Service } from 'homebridge';
import type MideaFADevice from '../devices/fa/MideaFADevice.js';
import type { FAAttributes } from '../devices/fa/MideaFADevice.js';
import type { MideaAccessory, MideaPlatform } from '../platform.js';
import type { DeviceConfig } from '../platformUtils.js';
import BaseAccessory from './BaseAccessory.js';

export default class FanAccessory extends BaseAccessory<MideaFADevice> {
  protected service: Service;

  /*********************************************************************
   * Constructor registers all the service types with Homebridge, registers
   * a callback function with the MideaDevice class, and requests device status.
   */
  constructor(
    platform: MideaPlatform,
    accessory: MideaAccessory,
    protected readonly device: MideaFADevice,
    protected readonly configDev: DeviceConfig,
  ) {
    super(platform, accessory, device, configDev);

    this.service = this.accessory.getService(this.platform.Service.Fanv2) || this.accessory.addService(this.platform.Service.Fanv2);

    this.service.getCharacteristic(this.platform.Characteristic.Active).onGet(this.getActive.bind(this)).onSet(this.setActive.bind(this));

    // this.service
    //   .getCharacteristic(this.platform.Characteristic.TargetFanState)
    //   .onGet(this.getTargetFanState.bind(this))
    //   .onSet(this.setTargetFanState.bind(this));

    this.service.getCharacteristic(this.platform.Characteristic.CurrentFanState).onGet(this.getCurrentFanState.bind(this));

    this.service
      .getCharacteristic(this.platform.Characteristic.RotationSpeed)
      .setProps({ minValue: 0, maxValue: 100, minStep: 1 })
      .onGet(this.getRotationSpeed.bind(this))
      .onSet(this.setRotationSpeed.bind(this));

    // this.service
    //   .getCharacteristic(this.platform.Characteristic.RotationDirection)
    //   .onGet(this.getRotationDirection.bind(this))
    //   .onSet(this.setRotationDirection.bind(this));

    this.service.getCharacteristic(this.platform.Characteristic.SwingMode).onGet(this.getSwingMode.bind(this)).onSet(this.setSwingMode.bind(this));

    this.service
      .getCharacteristic(this.platform.Characteristic.LockPhysicalControls)
      .onGet(this.getLockPhysicalControls.bind(this))
      .onSet(this.setLockPhysicalControls.bind(this));
  }

  async updateCharacteristics(attributes: Partial<FAAttributes>) {
    let updateState = false;
    let updateSpeed = false;
    for (const [k, v] of Object.entries(attributes)) {
      this.platform.log.debug(`[${this.device.name}] Set attribute ${k} to: ${v}`);
      switch (k.toLowerCase()) {
        case 'power':
          updateState = true;
          updateSpeed = true;
          break;
        case 'mode':
          break;
        case 'fan_speed':
          updateSpeed = true;
          updateState = true;
          break;
        case 'child_lock':
          this.service.updateCharacteristic(this.platform.Characteristic.LockPhysicalControls, this.getLockPhysicalControls());
          break;
        case 'oscillate':
        case 'oscillation_angle':
        case 'oscillation_mode':
        case 'tilting_angle':
          this.service.updateCharacteristic(this.platform.Characteristic.SwingMode, this.getSwingMode());
          break;
        default:
          this.platform.log.debug(`[${this.device.name}] Attempt to set unsupported attribute ${k} to ${v}`);
          break;
      }
    }
    if (updateState) {
      this.service.updateCharacteristic(this.platform.Characteristic.Active, this.getActive());
      this.service.updateCharacteristic(this.platform.Characteristic.CurrentFanState, this.getCurrentFanState());
    }
    if (updateSpeed) {
      this.service.updateCharacteristic(this.platform.Characteristic.RotationSpeed, this.getRotationSpeed());
    }
  }

  getActive(): CharacteristicValue {
    return this.device.attributes.POWER ? this.platform.Characteristic.Active.ACTIVE : this.platform.Characteristic.Active.INACTIVE;
  }

  async setActive(value: CharacteristicValue) {
    await this.device.set_attribute({ POWER: value === this.platform.Characteristic.Active.ACTIVE });
  }

  getTargetFanState(): CharacteristicValue {
    return this.device.attributes.MODE;
  }

  async setTargetFanState(_value: CharacteristicValue) {
    throw new Error('Method not implemented.');
  }

  getCurrentFanState(): CharacteristicValue {
    return this.device.attributes.POWER
      ? this.device.attributes.FAN_SPEED > 0
        ? this.platform.Characteristic.CurrentFanState.BLOWING_AIR
        : this.platform.Characteristic.CurrentFanState.IDLE
      : this.platform.Characteristic.CurrentFanState.INACTIVE;
  }

  private getSpeedCount(): number {
    return this.device.speed_count > 0 ? this.device.speed_count : 3;
  }

  getRotationSpeed(): CharacteristicValue {
    if (!this.device.attributes.POWER || this.device.attributes.FAN_SPEED <= 0) {
      return 0;
    }
    const speedCount = this.getSpeedCount();
    const clamped = Math.min(speedCount, Math.max(1, this.device.attributes.FAN_SPEED));
    return Math.min(100, Math.round((clamped * 100) / speedCount));
  }

  async setRotationSpeed(value: CharacteristicValue) {
    const pct = Number(value);
    if (!Number.isFinite(pct) || pct <= 0) {
      await this.device.set_attribute({ POWER: false });
      return;
    }
    const speedCount = this.getSpeedCount();
    const gear = Math.max(1, Math.min(speedCount, Math.round((pct * speedCount) / 100)));
    const payload: Partial<FAAttributes> = this.device.attributes.POWER ? { FAN_SPEED: gear } : { POWER: true, FAN_SPEED: gear };
    await this.device.set_attribute(payload);
  }

  getRotationDirection(): CharacteristicValue {
    throw new Error('Method not implemented.');
  }

  async setRotationDirection(_value: CharacteristicValue) {
    throw new Error('Method not implemented.');
  }

  getSwingMode(): CharacteristicValue {
    return this.device.attributes.OSCILLATE ? this.platform.Characteristic.SwingMode.SWING_ENABLED : this.platform.Characteristic.SwingMode.SWING_DISABLED;
  }

  async setSwingMode(value: CharacteristicValue) {
    await this.device.set_attribute({
      OSCILLATE: value === this.platform.Characteristic.SwingMode.SWING_ENABLED,
    });
  }

  getLockPhysicalControls(): CharacteristicValue {
    return this.device.attributes.CHILD_LOCK
      ? this.platform.Characteristic.LockPhysicalControls.CONTROL_LOCK_ENABLED
      : this.platform.Characteristic.LockPhysicalControls.CONTROL_LOCK_DISABLED;
  }

  async setLockPhysicalControls(value: CharacteristicValue) {
    await this.device.set_attribute({ CHILD_LOCK: value === this.platform.Characteristic.LockPhysicalControls.CONTROL_LOCK_ENABLED });
  }
}
