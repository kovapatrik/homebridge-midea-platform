/***********************************************************************
 * Midea Cloud access functions
 *
 * Copyright (c) 2023 Kovalovszky Patrik, https://github.com/kovapatrik
 * Portions Copyright (c) 2023 David Kerr, https://github.com/dkerr64
 *
 * With thanks to https://github.com/georgezhao2010/midea_ac_lan and
 *                https://github.com/mill1000/midea-msmart
 *
 */
import { randomBytes } from 'node:crypto';
import type { Endianness } from './MideaConstants.js';
import {
  ArtisonClimaSecurity,
  CloudSecurity,
  MeijuCloudSecurity,
  MSmartHomeCloudSecurity,
  NetHomePlusSecurity,
  type ProxiedSecurity,
  type SimpleSecurity,
} from './MideaSecurity.js';
import { localTimestamp, numberToUint8Array } from './MideaUtils.js';

export abstract class CloudBase<S extends CloudSecurity> {
  protected readonly CLIENT_TYPE = 1;
  protected readonly FORMAT = 2;
  protected readonly LANGUAGE = 'en_US';

  protected abstract readonly APP_ID: string;
  protected abstract readonly API_URL: string;
  protected readonly DEVICE_ID = randomBytes(8).toString('hex');

  protected access_token?: string;
  protected uid?: string;
  protected key?: string;

  public loggedIn = false;
  private login_promise?: Promise<void>;

  constructor(
    protected readonly account: string,
    protected readonly password: string,
    protected readonly security: S,
  ) {}

  protected timestamp() {
    return localTimestamp();
  }

  abstract buildRequestData(): { [key: string]: string | number };

  abstract apiRequest(endpoint: string, data: { [key: string]: any }): Promise<any>;

  isProxied(): boolean {
    return this.security.IS_PROXIED;
  }

  async getLoginId() {
    try {
      const response = await this.apiRequest('/v1/user/login/id/get', {
        ...this.buildRequestData(),
        loginAccount: this.account,
      });
      if (response) {
        return response.loginId;
      }
    } catch (e) {
      const msg = e instanceof Error ? e.stack : e;
      throw new Error(`Failed to get login ID:\n${msg}`, { cause: e });
    }
  }

  protected abstract perform_login(): Promise<void>;

  // Concurrent callers share the in-flight login, so a failure is reported
  // to all of them once instead of every waiter retrying in turn.
  login(): Promise<void> {
    if (this.loggedIn) {
      return Promise.resolve();
    }
    this.login_promise ??= this.perform_login().finally(() => {
      this.login_promise = undefined;
    });
    return this.login_promise;
  }

  async getTokenKey(device_id: number, endianess: Endianness): Promise<[Buffer, Buffer]> {
    const udpid = CloudSecurity.getUDPID(numberToUint8Array(device_id, 6, endianess));
    const response = await this.apiRequest('/v1/iot/secure/getToken', {
      ...this.buildRequestData(),
      udpid: udpid,
      applianceCodes: device_id.toString(),
    });

    if (response) {
      for (const token of response.tokenlist) {
        if (token.udpId === udpid) {
          return [Buffer.from(token.token, 'hex'), Buffer.from(token.key, 'hex')];
        }
      }
    } else {
      throw new Error('Failed to get token.');
    }

    throw new Error(`No token/key found for udpid ${udpid}.`);
  }
}

type DataObject = { [key: string]: any };

const REQUEST_TIMEOUT_MS = 10_000;

async function fetchOk(url: string, init?: RequestInit) {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`HTTP ${response.status} ${response.statusText}`);
  }
  return response;
}

export abstract class ProxiedCloudBase<S extends ProxiedSecurity> extends CloudBase<S> {
  async apiRequest(endpoint: string, data: { [key: string]: any }) {
    const url = `${this.API_URL}${endpoint}`;
    const random = randomBytes(16).toString('hex');
    const sign = this.security.sign(JSON.stringify(data), random);
    const headers: DataObject = {
      'Content-Type': 'application/json',
      secretVersion: '1',
      sign: sign,
      random: random,
    };
    if (this.uid) {
      headers.uid = this.uid;
    }
    if (this.access_token) {
      headers.accessToken = this.access_token;
    }

    for (let retryCount = 0; retryCount < 3; retryCount++) {
      try {
        const response = await fetchOk(url, { method: 'POST', headers, body: JSON.stringify(data) });
        const json = (await response.json()) as DataObject;
        if (json.code !== undefined) {
          if (Number.parseInt(json.code) === 0) {
            return json.data;
          }
        }
        // If we got here, the API returned an error code
        if (retryCount === 2) {
          // Last retry
          throw new Error(`Error response from API: ${JSON.stringify(json)}`);
        }
        // Otherwise continue to retry
      } catch (error) {
        if (retryCount === 2) {
          // Last retry
          throw new Error(`Error while sending request to ${url}: ${error}`, { cause: error });
        }
        // Otherwise continue to retry
      }
    }
    throw new Error(`Failed to send request to ${url}.`);
  }

  buildRequestData(): DataObject {
    return {
      appId: this.APP_ID,
      format: this.FORMAT,
      clientType: this.CLIENT_TYPE,
      language: this.LANGUAGE,
      src: this.APP_ID,
      stamp: this.timestamp(),
      deviceId: this.DEVICE_ID,
      reqId: randomBytes(16).toString('hex'),
    };
  }

  protected async perform_login() {
    try {
      const login_id = await this.getLoginId();
      // const iotData = this.buildRequestData();
      // delete iotData.uid;

      const response = await this.apiRequest('/mj/user/login', {
        data: {
          platform: this.FORMAT,
          deviceId: this.DEVICE_ID,
        },
        iotData: {
          appId: this.APP_ID,
          clientType: this.CLIENT_TYPE,
          iampwd: this.security.encrpytIAMPassword(login_id, this.password),
          loginAccount: this.account,
          password: this.security.encrpytPassword(login_id, this.password),
          pushToken: randomBytes(16).toString('base64url'),
          reqId: randomBytes(16).toString('hex'),
          src: this.APP_ID,
          stamp: this.timestamp(),
        },
      });

      if (response) {
        this.access_token = response.mdata.accessToken;
        if (response.key !== undefined) {
          this.key = response.key;
        }
        this.loggedIn = true;
      } else {
        this.loggedIn = false;
        throw new Error('Failed to login.');
      }
    } catch (e) {
      const msg = e instanceof Error ? e.stack : e;
      throw new Error(`Failed to login:\n${msg}`, { cause: e });
    }
  }

  async getProtocolLua(deviceType: number, serialNumber: string, manufacturerCode = '0000') {
    const response = await this.apiRequest('/v2/luaEncryption/luaGet', {
      ...this.buildRequestData(),
      applianceMFCode: manufacturerCode,
      applianceSn: this.security.encryptAESAppKey(Buffer.from(serialNumber, 'utf8')).toString('hex'),
      applianceType: `0x${deviceType.toString(16).padStart(2, '0')}`,
      encryptedType: 2,
      version: '0',
    });

    if (response?.url) {
      const lua = await fetchOk(response.url);
      const encrypted_data = Buffer.from(await lua.text(), 'hex');
      const file_data = this.security.decryptAESAppKey(encrypted_data).toString('utf8');
      if (file_data) {
        return file_data;
      }
      throw new Error('Failed to decrypt protocol.');
    }

    throw new Error('Failed to get protocol.');
  }

  async getPlugin(deviceType: number, serialNumber: string) {
    const response = await this.apiRequest('/v1/plugin/update/overseas/get', {
      ...this.buildRequestData(),
      clientVersion: '0',
      uid: this.uid ?? randomBytes(16).toString('hex'),
      applianceList: [
        {
          appModel: serialNumber.substring(9, 17),
          appType: `0x${deviceType.toString(16).padStart(2, '0')}`,
          modelNumber: '0',
        },
      ],
    });

    if (response) {
      return response;
    }

    throw new Error('Failed to get plugin.');
  }
}

class MSmartHomeCloud extends ProxiedCloudBase<MSmartHomeCloudSecurity> {
  protected readonly APP_ID = '1010';
  protected readonly API_URL = 'https://mp-prod.appsmb.com/mas/v5/app/proxy?alias=';

  constructor(account: string, password: string) {
    super(account, password, new MSmartHomeCloudSecurity());
  }
}

// oxlint-disable-next-line no-unused-vars
class MeijuCloud extends ProxiedCloudBase<MeijuCloudSecurity> {
  protected readonly APP_ID = '1010';
  protected readonly API_URL = 'https://mp-prod.smartmidea.net/mas/v5/app/proxy?alias=';

  constructor(account: string, password: string) {
    super(account, password, new MeijuCloudSecurity());
  }
}

abstract class SimpleCloud<T extends SimpleSecurity> extends CloudBase<T> {
  protected sessionId?: string;

  buildRequestData() {
    const data: DataObject = {
      appId: this.APP_ID,
      format: 2,
      clientType: 1,
      language: this.LANGUAGE,
      src: this.APP_ID,
      stamp: this.timestamp(),
      deviceId: this.DEVICE_ID,
    };
    if (this.sessionId) {
      data.sessionId = this.sessionId;
    }
    return data;
  }

  async apiRequest(endpoint: string, data: { [key: string]: any }, header?: { [key: string]: any } | undefined) {
    const headers = {
      ...header,
    };
    if (data.stamp === undefined) {
      data.stamp = this.timestamp();
    }

    const url = `${this.API_URL}${endpoint}`;
    const queryParams = new URLSearchParams(data);
    queryParams.sort();
    data.sign = this.security.sign(url, queryParams.toString());

    if (this.uid) {
      headers.uid = this.uid;
    }
    if (this.access_token) {
      headers.accessToken = this.access_token;
    }
    const payload = new URLSearchParams(data);

    for (let retryCount = 0; retryCount < 3; retryCount++) {
      try {
        const response = await fetchOk(url, { method: 'POST', headers, body: payload });
        const json = (await response.json()) as DataObject;
        if (json.errorCode !== undefined && Number.parseInt(json.errorCode) === 0 && json.result !== undefined) {
          return json.result;
        }
        // If we got here, the API returned an error code
        if (retryCount === 2) {
          // Last retry
          throw new Error(`Error response from API: ${JSON.stringify(json)}`);
        }
        // Otherwise continue to retry
      } catch (error) {
        if (retryCount === 2) {
          // Last retry
          throw new Error(`Error while sending request to ${url}: ${error}`, { cause: error });
        }
        // Otherwise continue to retry
      }
    }
    throw new Error(`Failed to send request to ${url}.`);
  }

  protected async perform_login() {
    try {
      const login_id = await this.getLoginId();
      const data: DataObject = {
        ...this.buildRequestData(),
        loginAccount: this.account,
        password: this.security.encrpytPassword(login_id, this.password),
      };
      if (this.sessionId) {
        data.sessionId = this.sessionId;
      }
      const response = await this.apiRequest('/v1/user/login', data);
      if (response) {
        this.access_token = response.accessToken;
        this.sessionId = response.sessionId;
        this.uid = response.userId;
        this.loggedIn = true;
      } else {
        this.loggedIn = false;
        throw new Error('Failed to login.');
      }
    } catch (e) {
      const msg = e instanceof Error ? e.stack : e;
      throw new Error(`Failed to login:\n${msg}`, { cause: e });
    }
  }
}

class NetHomePlusCloud extends SimpleCloud<NetHomePlusSecurity> {
  protected readonly APP_ID = '1017';
  protected readonly API_URL = 'https://mapp.appsmb.com';

  constructor(account: string, password: string) {
    super(account, password, new NetHomePlusSecurity());
  }
}

// oxlint-disable-next-line no-unused-vars
class AristonClimaCloud extends SimpleCloud<ArtisonClimaSecurity> {
  protected readonly APP_ID = '1005';
  protected readonly API_URL = 'https://mapp.appsmb.com';

  constructor(account: string, password: string) {
    super(account, password, new ArtisonClimaSecurity());
  }
}

export default function createCloud(account: string, password: string, cloud: string): CloudBase<CloudSecurity> {
  switch (cloud) {
    case 'Midea SmartHome (MSmartHome)':
      return new MSmartHomeCloud(account, password);
    // case 'Meiju':
    //   return new MeijuCloud(account, password);
    case 'NetHome Plus':
      return new NetHomePlusCloud(account, password);
    // case 'Ariston Clima':
    //   return new AristonClimaCloud(account, password);
    default:
      throw new Error(`Cloud ${cloud} is not supported.`);
  }
}
