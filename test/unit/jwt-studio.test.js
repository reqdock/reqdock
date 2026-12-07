'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const {
  SUPPORTED_ALGORITHMS,
  signJwt,
  verifyJwt
} = require('../../main/jwt-studio');

describe('main/jwt-studio', () => {
  it('exposes the expected supported algorithms', () => {
    assert.deepEqual(
      [...SUPPORTED_ALGORITHMS],
      ['HS256', 'HS384', 'HS512', 'RS256', 'ES256', 'none']
    );
  });

  for (const alg of ['HS256', 'HS384', 'HS512']) {
    it(`signs and verifies ${alg} with utf8 secret`, () => {
      const secret = `utf8-secret-for-${alg}-!@#`;
      const claims = { sub: 'user-42', role: 'admin', iat: 1700000000 };
      const signed = signJwt({
        header: { kid: 'k1' },
        claims,
        algorithm: alg,
        secretOrPrivateKey: secret
      });
      assert.equal(signed.ok, true);
      assert.equal(signed.token.split('.').length, 3);

      const verified = verifyJwt({
        token: signed.token,
        secretOrPublicKey: secret
      });
      assert.equal(verified.ok, true);
      assert.equal(verified.valid, true);
      assert.deepEqual(verified.header, { kid: 'k1', alg, typ: 'JWT' });
      assert.deepEqual(verified.claims, claims);

      const wrongSecret = verifyJwt({
        token: signed.token,
        secretOrPublicKey: `${secret}-wrong`
      });
      assert.equal(wrongSecret.ok, true);
      assert.equal(wrongSecret.valid, false);
      assert.ok(typeof wrongSecret.reason === 'string' && wrongSecret.reason.length > 0);

      const parts = signed.token.split('.');
      const tamperedClaims = Buffer.from(JSON.stringify({ ...claims, role: 'super' }), 'utf8').toString('base64url');
      const tampered = verifyJwt({
        token: `${parts[0]}.${tamperedClaims}.${parts[2]}`,
        secretOrPublicKey: secret
      });
      assert.equal(tampered.ok, true);
      assert.equal(tampered.valid, false);
    });
  }

  it('supports base64 and base64url secretEncoding for HMAC', () => {
    const rawKey = crypto.randomBytes(32);
    const stdBase64 = rawKey.toString('base64');
    const urlBase64 = rawKey.toString('base64url');
    const claims = { sub: 'b64-user', n: 1 };

    const signedStd = signJwt({
      header: {},
      claims,
      algorithm: 'HS256',
      secretOrPrivateKey: stdBase64,
      secretEncoding: 'base64'
    });
    assert.equal(signedStd.ok, true);

    const signedUrl = signJwt({
      header: {},
      claims,
      algorithm: 'HS256',
      secretOrPrivateKey: urlBase64,
      secretEncoding: 'base64'
    });
    assert.equal(signedUrl.ok, true);
    assert.equal(signedStd.token, signedUrl.token);

    const verified = verifyJwt({
      token: signedStd.token,
      secretOrPublicKey: urlBase64,
      secretEncoding: 'base64'
    });
    assert.equal(verified.ok, true);
    assert.equal(verified.valid, true);
    assert.deepEqual(verified.claims, claims);

    const badBase64 = signJwt({
      header: {},
      claims,
      algorithm: 'HS256',
      secretOrPrivateKey: 'not-valid-base64!!!',
      secretEncoding: 'base64'
    });
    assert.equal(badBase64.ok, false);
    assert.equal(badBase64.error.code, 'JWT_INVALID_KEY');
  });

  it('signs and verifies RS256 and detects wrong key or tampered payload', () => {
    const rsa1 = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
    });
    const rsa2 = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
    });

    const claims = { iss: 'reqdock', sub: 'rsa-test', exp: 2000000000 };
    const signed = signJwt({
      header: { typ: 'JWT' },
      claims,
      algorithm: 'RS256',
      secretOrPrivateKey: rsa1.privateKey
    });
    assert.equal(signed.ok, true);

    const verified = verifyJwt({
      token: signed.token,
      secretOrPublicKey: rsa1.publicKey
    });
    assert.equal(verified.ok, true);
    assert.equal(verified.valid, true);
    assert.deepEqual(verified.header, { typ: 'JWT', alg: 'RS256' });
    assert.deepEqual(verified.claims, claims);

    const wrongKey = verifyJwt({
      token: signed.token,
      secretOrPublicKey: rsa2.publicKey
    });
    assert.equal(wrongKey.ok, true);
    assert.equal(wrongKey.valid, false);

    const parts = signed.token.split('.');
    const tamperedPayload = Buffer.from(JSON.stringify({ ...claims, sub: 'evil' }), 'utf8').toString('base64url');
    const tampered = verifyJwt({
      token: `${parts[0]}.${tamperedPayload}.${parts[2]}`,
      secretOrPublicKey: rsa1.publicKey
    });
    assert.equal(tampered.ok, true);
    assert.equal(tampered.valid, false);
  });

  it('signs and verifies ES256 with exact 64-byte IEEE P1363 signature', () => {
    const ec1 = crypto.generateKeyPairSync('ec', {
      namedCurve: 'prime256v1',
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
    });
    const ec2 = crypto.generateKeyPairSync('ec', {
      namedCurve: 'prime256v1',
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
    });
    const p384 = crypto.generateKeyPairSync('ec', {
      namedCurve: 'secp384r1',
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
    });

    const claims = { sub: 'ec-user', scope: 'read' };
    const signed = signJwt({
      header: {},
      claims,
      algorithm: 'ES256',
      secretOrPrivateKey: ec1.privateKey
    });
    assert.equal(signed.ok, true);

    const sigBytes = Buffer.from(signed.token.split('.')[2], 'base64url');
    assert.equal(sigBytes.length, 64, 'ES256 signature must be 64-byte IEEE P1363 (r || s)');

    const verified = verifyJwt({
      token: signed.token,
      secretOrPublicKey: ec1.publicKey
    });
    assert.equal(verified.ok, true);
    assert.equal(verified.valid, true);
    assert.deepEqual(verified.header, { alg: 'ES256', typ: 'JWT' });
    assert.deepEqual(verified.claims, claims);

    const wrongKey = verifyJwt({
      token: signed.token,
      secretOrPublicKey: ec2.publicKey
    });
    assert.equal(wrongKey.ok, true);
    assert.equal(wrongKey.valid, false);

    const parts = signed.token.split('.');
    const tamperedPayload = Buffer.from(JSON.stringify({ sub: 'attacker' }), 'utf8').toString('base64url');
    const tampered = verifyJwt({
      token: `${parts[0]}.${tamperedPayload}.${parts[2]}`,
      secretOrPublicKey: ec1.publicKey
    });
    assert.equal(tampered.ok, true);
    assert.equal(tampered.valid, false);

    const wrongCurveSign = signJwt({
      header: {},
      claims,
      algorithm: 'ES256',
      secretOrPrivateKey: p384.privateKey
    });
    assert.equal(wrongCurveSign.ok, false);
    assert.equal(wrongCurveSign.error.code, 'JWT_INVALID_KEY');

    const wrongCurveVerify = verifyJwt({
      token: signed.token,
      secretOrPublicKey: p384.publicKey
    });
    assert.equal(wrongCurveVerify.ok, false);
    assert.equal(wrongCurveVerify.error.code, 'JWT_INVALID_KEY');

    const badSigLen = verifyJwt({
      token: `${parts[0]}.${parts[1]}.${Buffer.alloc(70, 1).toString('base64url')}`,
      secretOrPublicKey: ec1.publicKey
    });
    assert.equal(badSigLen.ok, true);
    assert.equal(badSigLen.valid, false);
  });

  it('produces unsigned token for alg "none" and always rejects it on verify', () => {
    const signed = signJwt({
      header: { alg: 'HS256' },
      claims: { sub: 'anon', admin: true },
      algorithm: 'none',
      secretOrPrivateKey: ''
    });
    assert.equal(signed.ok, true);
    const parts = signed.token.split('.');
    assert.equal(parts.length, 3);
    assert.equal(parts[2], '');

    const decodedHeader = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    assert.equal(decodedHeader.alg, 'none');

    const verifiedEmpty = verifyJwt({
      token: signed.token,
      secretOrPublicKey: ''
    });
    assert.equal(verifiedEmpty.ok, true);
    assert.equal(verifiedEmpty.valid, false);
    assert.ok(verifiedEmpty.reason.includes('none'));
    assert.deepEqual(verifiedEmpty.claims, { sub: 'anon', admin: true });

    const uppercaseNoneToken = `${Buffer.from('{"alg":"NONE","typ":"JWT"}').toString('base64url')}.${parts[1]}.`;
    const verifiedUpper = verifyJwt({
      token: uppercaseNoneToken,
      secretOrPublicKey: 'any-secret'
    });
    assert.equal(verifiedUpper.ok, true);
    assert.equal(verifiedUpper.valid, false);
  });

  it('returns structured errors for malformed tokens, claims, headers, and keys without leaking secrets', () => {
    assert.equal(signJwt(null).ok, false);
    assert.equal(signJwt({ header: [], claims: {}, algorithm: 'HS256', secretOrPrivateKey: 'x' }).error.code, 'JWT_INVALID_HEADER');
    assert.equal(signJwt({ header: {}, claims: 'not-obj', algorithm: 'HS256', secretOrPrivateKey: 'x' }).error.code, 'JWT_INVALID_CLAIMS');
    assert.equal(signJwt({ header: {}, claims: {}, algorithm: 'PS256', secretOrPrivateKey: 'x' }).error.code, 'JWT_UNSUPPORTED_ALG');
    assert.equal(signJwt({ header: {}, claims: {}, algorithm: 'HS256', secretOrPrivateKey: '' }).error.code, 'JWT_MISSING_KEY');
    assert.equal(signJwt({ header: {}, claims: {}, algorithm: 'HS256', secretOrPrivateKey: 'x', secretEncoding: 'hex' }).error.code, 'JWT_INVALID_ENCODING');

    assert.equal(verifyJwt({ token: '', secretOrPublicKey: 'x' }).error.code, 'JWT_MALFORMED');
    assert.equal(verifyJwt({ token: 'only.two', secretOrPublicKey: 'x' }).error.code, 'JWT_MALFORMED');
    assert.equal(verifyJwt({ token: '!!!.abc.def', secretOrPublicKey: 'x' }).error.code, 'JWT_MALFORMED');
    assert.equal(verifyJwt({
      token: `${Buffer.from('[]').toString('base64url')}.${Buffer.from('{}').toString('base64url')}.sig`,
      secretOrPublicKey: 'x'
    }).error.code, 'JWT_MALFORMED');

    const marker = 'SECRET_LEAK_MARKER_XYZ_987654';
    const badPemSign = signJwt({
      header: {},
      claims: { sub: '1' },
      algorithm: 'RS256',
      secretOrPrivateKey: `-----BEGIN PRIVATE KEY-----\n${marker}\n-----END PRIVATE KEY-----`
    });
    assert.equal(badPemSign.ok, false);
    assert.equal(badPemSign.error.code, 'JWT_INVALID_KEY');
    assert.ok(!JSON.stringify(badPemSign).includes(marker));

    const validHs = signJwt({
      header: {},
      claims: { sub: '1' },
      algorithm: 'RS256',
      secretOrPrivateKey: crypto.generateKeyPairSync('rsa', {
        modulusLength: 2048,
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
      }).privateKey
    });
    const badPemVerify = verifyJwt({
      token: validHs.token,
      secretOrPublicKey: `-----BEGIN PUBLIC KEY-----\n${marker}\n-----END PUBLIC KEY-----`
    });
    assert.equal(badPemVerify.ok, false);
    assert.equal(badPemVerify.error.code, 'JWT_INVALID_KEY');
    assert.ok(!JSON.stringify(badPemVerify).includes(marker));

    const ecKey = crypto.generateKeyPairSync('ec', {
      namedCurve: 'prime256v1',
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
    });
    const wrongAlgKey = signJwt({
      header: {},
      claims: { sub: '1' },
      algorithm: 'RS256',
      secretOrPrivateKey: ecKey.privateKey
    });
    assert.equal(wrongAlgKey.ok, false);
    assert.equal(wrongAlgKey.error.code, 'JWT_INVALID_KEY');
    assert.ok(!JSON.stringify(wrongAlgKey).includes('BEGIN PRIVATE KEY'));
  });
});
