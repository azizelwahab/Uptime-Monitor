const { createHash, randomBytes, randomUUID } = require('node:crypto');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { z } = require('zod');
const { HttpError } = require('../middleware/errors');

const bcryptCost = 12;
// An unprivileged dummy bcrypt hash keeps the unknown-email path at the same cost.
const dummyHash =
  '$2b$12$piAm3wBv60.sd1gj2BPbkuDhIqjFgBN1A7MnDxst7LhpAUjYWr7Le';
const accessOptions = {
  issuer: 'uptime-monitor',
  audience: 'uptime-monitor-api',
};
const accessClaims = z.object({ sub: z.uuid(), exp: z.number().int() });
const hashRefresh = (token) => createHash('sha256').update(token).digest('hex');

function createAuthService(repository, config) {
  const expiresIn = config.JWT_EXPIRES_SECONDS;

  function issueAccess(userId, refreshToken) {
    const accessToken = jwt.sign({}, config.JWT_SECRET, {
      ...accessOptions,
      algorithm: 'HS256',
      subject: userId,
      expiresIn,
    });
    return { accessToken, refreshToken, expiresIn, tokenType: 'Bearer' };
  }

  function verifyAccess(token) {
    try {
      const claims = jwt.verify(token, config.JWT_SECRET, {
        ...accessOptions,
        algorithms: ['HS256'],
      });
      return accessClaims.parse(claims).sub;
    } catch {
      throw new HttpError(401, 'INVALID_ACCESS_TOKEN', 'Invalid access token');
    }
  }

  async function createRefresh(userId, familyId, client) {
    const token = randomBytes(32).toString('base64url');
    await repository.insertRefresh(
      {
        userId,
        familyId,
        hash: hashRefresh(token),
        expiresIn: config.REFRESH_TOKEN_EXPIRES_SECONDS,
      },
      client,
    );
    return token;
  }

  async function register({ email, password }) {
    const passwordHash = await bcrypt.hash(password, bcryptCost);
    try {
      return await repository.createUser(email, passwordHash);
    } catch (error) {
      if (error.code === '23505' && error.constraint === 'users_email_ci') {
        throw new HttpError(409, 'EMAIL_IN_USE', 'Email is already registered');
      }
      throw error;
    }
  }

  async function login({ email, password }) {
    const user = await repository.findCredentials(email);
    const hash = user?.password_hash ?? dummyHash;
    const matches = await bcrypt.compare(password, hash);
    if (!user || !matches)
      throw new HttpError(
        401,
        'INVALID_CREDENTIALS',
        'Invalid email or password',
      );
    return issueAccess(user.id, await createRefresh(user.id, randomUUID()));
  }

  async function refresh(refreshToken) {
    const rotated = await repository.changeRefresh(
      hashRefresh(refreshToken),
      async (client, token) => {
        if (token.revoked_at) {
          await repository.revokeFamily(client, token);
          return null;
        }
        if (token.expired) return null;
        await repository.revokeRefresh(client, token.id);
        return {
          userId: token.user_id,
          token: await createRefresh(token.user_id, token.family_id, client),
        };
      },
    );

    // Report generic failure only after the repository has committed reuse revocation.
    if (!rotated)
      throw new HttpError(
        401,
        'INVALID_REFRESH_TOKEN',
        'Invalid refresh token',
      );
    return issueAccess(rotated.userId, rotated.token);
  }

  async function logout(refreshToken) {
    await repository.changeRefresh(hashRefresh(refreshToken), (client, token) =>
      repository.revokeFamily(client, token),
    );
  }

  async function profile(userId) {
    const user = await repository.findProfile(userId);
    if (!user)
      throw new HttpError(401, 'INVALID_ACCESS_TOKEN', 'Invalid access token');
    return user;
  }

  return { register, login, refresh, logout, profile, verifyAccess };
}

module.exports = { createAuthService };
