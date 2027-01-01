import { NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import * as bcrypt from 'bcryptjs';
import { Role } from '../../common/enums';
import { ROLES_KEY } from '../../common/decorators/roles.decorator';
import { ResetPasswordDto } from './dto/user.dto';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';

// ts-jest cannot resolve the enum @Prop types in the schema; the model is faked here anyway.
jest.mock('./schemas/user.schema', () => ({ User: class User {} }));

describe('reset password (super admin)', () => {
  const setup = (found: any) => {
    const model: any = {
      findByIdAndUpdate: jest.fn(() => ({ exec: async () => found })),
    };
    return { model, service: new UsersService(model) };
  };

  it('stores a hash of the new password and drops the refresh token', async () => {
    const { model, service } = setup({ _id: 'u1' });
    await expect(
      service.resetPassword('u1', 'NewPass123'),
    ).resolves.toBeUndefined();

    const [id, update] = model.findByIdAndUpdate.mock.calls[0];
    expect(id).toBe('u1');
    expect(update.refreshToken).toBeNull();
    expect(update.password).not.toBe('NewPass123');
    expect(await bcrypt.compare('NewPass123', update.password)).toBe(true);
  });

  it('404s for an unknown user', async () => {
    const { service } = setup(null);
    await expect(service.resetPassword('nope', 'NewPass123')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('is limited to super admin', () => {
    expect(
      Reflect.getMetadata(ROLES_KEY, UsersController.prototype.resetPassword),
    ).toEqual([Role.SUPER_ADMIN]);
  });

  it('applies the usual password rules', async () => {
    const errors = (newPassword?: string) =>
      validate(plainToInstance(ResetPasswordDto, { newPassword }));
    expect(await errors('NewPass123')).toHaveLength(0);
    expect(await errors('Ab1')).toHaveLength(1);
    expect(await errors('alllowercase1')).toHaveLength(1);
    expect(await errors(undefined)).toHaveLength(1);
  });
});
