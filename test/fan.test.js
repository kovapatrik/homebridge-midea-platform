import assert from 'node:assert/strict';
import test from 'node:test';
import { Accessory, Characteristic, Service, uuid } from '@homebridge/hap-nodejs';
import FanAccessory from '../src/accessory/FanAccessory.ts';
import { DeviceType, ProtocolVersion } from '../src/core/MideaConstants.ts';
import MideaFADevice from '../src/devices/fa/MideaFADevice.ts';
import { FAGeneralMessageBody, MessageSet } from '../src/devices/fa/MideaFAMessage.ts';
import { defaultConfig, defaultDeviceConfig } from '../src/platformUtils.ts';

const logger = {
  debug() {},
  error() {},
  info() {},
  warn() {},
};

function createDevice({ model = 'test', faOptions = {} } = {}) {
  const deviceConfig = structuredClone(defaultDeviceConfig);
  deviceConfig.FA_options = { ...deviceConfig.FA_options, ...faOptions };
  const device = new MideaFADevice(
    logger,
    {
      ip: '127.0.0.1',
      port: 6444,
      id: 1,
      model,
      sn: 'test',
      name: 'Test Fan',
      type: DeviceType.FAN,
      version: ProtocolVersion.V3,
    },
    structuredClone(defaultConfig),
    deviceConfig,
  );
  const sent = [];
  device.build_send = async (message) => {
    sent.push(message);
    await new Promise((resolve) => setImmediate(resolve));
  };
  return { device, sent, deviceConfig };
}

function createAccessory(options = {}) {
  const { device, sent, deviceConfig } = createDevice(options);
  const accessory = new Accessory('Test Fan', uuid.generate(`test-fan-${options.model ?? 'default'}`));
  accessory.context = {};
  const platform = { Service, Characteristic, log: logger };
  const handler = new FanAccessory(platform, accessory, device, deviceConfig);
  return { accessory, device, handler, sent };
}

function report(device, attributes) {
  Object.assign(device.attributes, attributes);
  device.update(attributes);
}

test('MessageSet keeps power off when mode is also set and keeps oscillate off when angle/mode are set', () => {
  const offPower = new MessageSet(0, 0);
  offPower.power = false;
  offPower.mode = 0;
  assert.equal(offPower._body[3], 0x00);

  const offSwing = new MessageSet(0, 0);
  offSwing.oscillate = false;
  offSwing.oscillation_angle = 3;
  offSwing.oscillation_mode = 1;
  assert.equal(offSwing._body[7], 0x00);
});

test('set_attribute sends only changed attributes so power off and oscillate off work', async () => {
  const { device, sent } = createDevice();
  device.attributes.POWER = true;
  device.attributes.OSCILLATE = true;

  await device.set_attribute({ POWER: false });
  let body = sent.at(-1)._body;
  assert.equal(body[3], 0x00);
  assert.equal(body[7], 0x80);

  await device.set_attribute({ OSCILLATE: false });
  body = sent.at(-1)._body;
  assert.equal(body[3], 0x80);
  assert.equal(body[7], 0x00);

  await device.set_attribute({ OSCILLATE: true });
  body = sent.at(-1)._body;
  assert.equal(body[3], 0x80);
  assert.equal(body[7], 0x33);
});

test('setting non-zero fan speed while off powers the fan on and concurrent scene calls serialize cleanly', async () => {
  const { device, sent } = createDevice({ model: 'BGF10000' });

  await Promise.all([device.set_attribute({ POWER: true }), device.set_attribute({ FAN_SPEED: 6 })]);

  assert.equal(device.attributes.POWER, true);
  assert.equal(device.attributes.FAN_SPEED, 6);
  const lastBody = sent.at(-1)._body;
  assert.equal(lastBody[4], 6);

  device.attributes.POWER = false;
  await device.set_attribute({ FAN_SPEED: 3 });
  assert.equal(device.attributes.POWER, true);
  assert.equal(sent.at(-1)._body[3], 0x01);
  assert.equal(sent.at(-1)._body[4], 3);
});

test('failed command restores previous attributes and rejects', async () => {
  const { device } = createDevice();
  device.attributes.POWER = true;
  device.build_send = async () => {
    throw new Error('write failed');
  };

  await assert.rejects(device.set_attribute({ POWER: false }), /write failed/);
  assert.equal(device.attributes.POWER, true);
});

test('FanAccessory exposes SwingMode and updates all characteristics from uppercase attribute reports', () => {
  const { accessory, device } = createAccessory({ model: 'BGF10000' });
  const fan = accessory.getService(Service.Fanv2);

  assert.ok(fan.testCharacteristic(Characteristic.SwingMode));

  report(device, { POWER: true, FAN_SPEED: 6, OSCILLATE: true, CHILD_LOCK: true });
  assert.equal(fan.getCharacteristic(Characteristic.Active).value, Characteristic.Active.ACTIVE);
  assert.equal(fan.getCharacteristic(Characteristic.CurrentFanState).value, Characteristic.CurrentFanState.BLOWING_AIR);
  assert.equal(fan.getCharacteristic(Characteristic.RotationSpeed).value, 50);
  assert.equal(fan.getCharacteristic(Characteristic.SwingMode).value, Characteristic.SwingMode.SWING_ENABLED);
  assert.equal(fan.getCharacteristic(Characteristic.LockPhysicalControls).value, Characteristic.LockPhysicalControls.CONTROL_LOCK_ENABLED);

  report(device, { POWER: false, OSCILLATE: false, CHILD_LOCK: false });
  assert.equal(fan.getCharacteristic(Characteristic.Active).value, Characteristic.Active.INACTIVE);
  assert.equal(fan.getCharacteristic(Characteristic.CurrentFanState).value, Characteristic.CurrentFanState.INACTIVE);
  assert.equal(fan.getCharacteristic(Characteristic.RotationSpeed).value, 0);
  assert.equal(fan.getCharacteristic(Characteristic.SwingMode).value, Characteristic.SwingMode.SWING_DISABLED);
  assert.equal(fan.getCharacteristic(Characteristic.LockPhysicalControls).value, Characteristic.LockPhysicalControls.CONTROL_LOCK_DISABLED);
});

test('FanAccessory maps RotationSpeed percentages to model speed_count and back', async () => {
  // Default model: 3 speeds
  const defaultFan = createAccessory();
  await defaultFan.accessory.getService(Service.Fanv2).getCharacteristic(Characteristic.RotationSpeed).handleSetRequest(100);
  assert.equal(defaultFan.device.attributes.FAN_SPEED, 3);
  assert.equal(defaultFan.sent.at(-1)._body[4], 3);

  // BGF10000: 12 speeds with bijection across all 12 gears
  const bugu = createAccessory({ model: 'BGF10000' });
  const speedChar = bugu.accessory.getService(Service.Fanv2).getCharacteristic(Characteristic.RotationSpeed);
  await speedChar.handleSetRequest(100);
  assert.equal(bugu.device.attributes.FAN_SPEED, 12);
  assert.equal(bugu.sent.at(-1)._body[4], 12);

  for (let gear = 1; gear <= 12; gear++) {
    bugu.device.attributes.POWER = true;
    bugu.device.attributes.FAN_SPEED = gear;
    const pct = await speedChar.handleGetRequest();
    const roundTripped = Math.max(1, Math.min(12, Math.round((pct * 12) / 100)));
    assert.equal(roundTripped, gear);
  }

  // Setting speed to 0 turns the fan off
  await speedChar.handleSetRequest(0);
  assert.equal(bugu.device.attributes.POWER, false);
  assert.equal(bugu.sent.at(-1)._body[3], 0x00);

  // Custom speedCount override (clamped within 1..26)
  const custom = createAccessory({ faOptions: { speedCount: 5 } });
  await custom.accessory.getService(Service.Fanv2).getCharacteristic(Characteristic.RotationSpeed).handleSetRequest(60);
  assert.equal(custom.device.attributes.FAN_SPEED, 3);

  // Concurrent HomeKit Active + RotationSpeed handlers in the same tick serialize cleanly
  const scene = createAccessory({ model: 'BGF10000' });
  const sceneFan = scene.accessory.getService(Service.Fanv2);
  await Promise.all([
    sceneFan.getCharacteristic(Characteristic.Active).handleSetRequest(Characteristic.Active.ACTIVE),
    sceneFan.getCharacteristic(Characteristic.RotationSpeed).handleSetRequest(50),
  ]);
  assert.equal(scene.device.attributes.POWER, true);
  assert.equal(scene.device.attributes.FAN_SPEED, 6);
  assert.equal(scene.sent.at(-1)._body[4], 6);

  // Setting speed to 0 while already off is a no-op
  const sentBefore = scene.sent.length;
  await sceneFan.getCharacteristic(Characteristic.Active).handleSetRequest(Characteristic.Active.INACTIVE);
  await sceneFan.getCharacteristic(Characteristic.RotationSpeed).handleSetRequest(0);
  assert.equal(scene.sent.length, sentBefore + 1);
});

test('FAGeneralMessageBody parses a captured BGF10000 status frame', () => {
  const frameBody = Buffer.from('00000000020100000000000000000000ffff0200', 'hex');
  const parsed = new FAGeneralMessageBody(frameBody);
  assert.equal(parsed.child_lock, false);
  assert.equal(parsed.power, false);
  assert.equal(parsed.mode, 0);
  assert.equal(parsed.fan_speed, 1);
  assert.equal(parsed.oscillate, false);
});
