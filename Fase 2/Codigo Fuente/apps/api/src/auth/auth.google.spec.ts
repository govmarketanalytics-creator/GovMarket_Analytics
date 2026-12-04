import {
  BadRequestException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { JwtService } from '@nestjs/jwt';
import { OAuth2Client, type LoginTicket } from 'google-auth-library';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EstadoUsuario,
  type Usuario,
} from '../usuarios/entities/usuario.entity';
import type { UsuariosService } from '../usuarios/usuarios.service';
import { AuthService } from './auth.service';

const usuarioBase = {
  id: '00000000-0000-4000-8000-000000000101',
  email: 'existente@gmail.com',
  estado: EstadoUsuario.ACTIVO,
  esSuperadministrador: false,
  correoVerificado: true,
  googleSub: null,
} as Usuario;

function prepararPrueba(
  clientId: string | undefined = 'cliente.apps.googleusercontent.com',
) {
  const usuarios = {
    buscarPorGoogleSub: vi.fn(
      async (_googleSub: string): Promise<Usuario | null> => null,
    ),
    buscarPorEmailConGoogleSub: vi.fn(
      async (_email: string): Promise<Usuario | null> => usuarioBase,
    ),
    vincularGoogle: vi.fn().mockResolvedValue(true),
    registrarGmailSiNoExiste: vi.fn(
      async (datos: {
        email: string;
        googleSub: string;
        nombres: string;
        apellidoPaterno: string;
      }): Promise<Usuario> => ({
        ...usuarioBase,
        email: datos.email,
        googleSub: datos.googleSub,
        nombres: datos.nombres,
        apellidoPaterno: datos.apellidoPaterno,
      }),
    ),
    buscarPorEmailParaAutenticacion: vi.fn(),
    buscarPorIdParaAutenticacion: vi.fn(),
  };
  const jwt = { signAsync: vi.fn().mockResolvedValue('jwt-local') };
  const config = {
    get: vi.fn().mockReturnValue(clientId),
    getOrThrow: vi.fn().mockReturnValue(900),
  };
  const servicio = new AuthService(
    usuarios as unknown as UsuariosService,
    jwt as unknown as JwtService,
    config as unknown as ConfigService,
  );
  return { servicio, usuarios, jwt };
}

function responderGoogle(payload: Record<string, unknown>) {
  return vi.spyOn(OAuth2Client.prototype, 'verifyIdToken').mockResolvedValue({
    getPayload: () => payload,
  } as unknown as LoginTicket);
}

describe('AuthService: acceso con Google', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it('requiere configuración y no consulta Google si falta el client ID', async () => {
    const { servicio } = prepararPrueba('');
    await expect(
      servicio.iniciarSesionConGoogle('token'),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('rechaza un token inválido', async () => {
    vi.spyOn(OAuth2Client.prototype, 'verifyIdToken').mockRejectedValue(
      new Error('firma inválida'),
    );
    const { servicio } = prepararPrueba();
    await expect(
      servicio.iniciarSesionConGoogle('token'),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rechaza correo sin verificar', async () => {
    responderGoogle({
      sub: 'google-id',
      email: 'existente@gmail.com',
      email_verified: false,
    });
    const { servicio, usuarios } = prepararPrueba();
    await expect(
      servicio.iniciarSesionConGoogle('token'),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(usuarios.vincularGoogle).not.toHaveBeenCalled();
  });

  it('no vincula por correo una cuenta manual sin verificar', async () => {
    responderGoogle({
      sub: 'google-id',
      email: 'existente@gmail.com',
      email_verified: true,
    });
    const { servicio, usuarios, jwt } = prepararPrueba();
    usuarios.buscarPorEmailConGoogleSub.mockResolvedValue({
      ...usuarioBase,
      correoVerificado: false,
    });
    await expect(servicio.iniciarSesionConGoogle('token')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(usuarios.vincularGoogle).not.toHaveBeenCalled();
    expect(jwt.signAsync).not.toHaveBeenCalled();
  });

  it('no vincula automáticamente una dirección que Google no administra', async () => {
    responderGoogle({
      sub: 'google-id',
      email: 'usuario@externo.cl',
      email_verified: true,
    });
    const { servicio, usuarios } = prepararPrueba();
    await expect(
      servicio.iniciarSesionConGoogle('token'),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(usuarios.buscarPorEmailConGoogleSub).not.toHaveBeenCalled();
    expect(usuarios.registrarGmailSiNoExiste).not.toHaveBeenCalled();
  });

  it('acepta una cuenta Workspace verificada cuyo dominio coincide con hd', async () => {
    responderGoogle({
      sub: 'workspace-id',
      email: 'persona@empresa.cl',
      email_verified: true,
      hd: 'empresa.cl',
    });
    const { servicio, usuarios } = prepararPrueba();
    usuarios.buscarPorEmailConGoogleSub.mockResolvedValue({
      ...usuarioBase,
      email: 'persona@empresa.cl',
    });
    await expect(
      servicio.iniciarSesionConGoogle('token'),
    ).resolves.toMatchObject({ accessToken: 'jwt-local' });
    expect(usuarios.vincularGoogle).toHaveBeenCalledWith(
      usuarioBase.id,
      'workspace-id',
    );
  });

  it('registra Gmail nuevo sin contraseña ni permisos de superadministrador', async () => {
    responderGoogle({
      sub: 'google-id',
      email: 'Nueva@Gmail.com',
      email_verified: true,
      given_name: 'Nueva',
      family_name: 'Persona',
    });
    const { servicio, usuarios, jwt } = prepararPrueba();
    usuarios.buscarPorEmailConGoogleSub.mockResolvedValue(null);
    await expect(
      servicio.iniciarSesionConGoogle('token'),
    ).resolves.toMatchObject({
      accessToken: 'jwt-local',
    });
    expect(usuarios.registrarGmailSiNoExiste).toHaveBeenCalledWith({
      email: 'nueva@gmail.com',
      googleSub: 'google-id',
      nombres: 'Nueva',
      apellidoPaterno: 'Persona',
    });
    expect(usuarios.vincularGoogle).not.toHaveBeenCalled();
    expect(jwt.signAsync).toHaveBeenCalledWith(
      expect.objectContaining({ esSuperadministrador: false }),
    );
  });

  it('no registra una cuenta Workspace nueva sin autorización previa', async () => {
    responderGoogle({
      sub: 'workspace-id',
      email: 'nueva@empresa.cl',
      email_verified: true,
      hd: 'empresa.cl',
    });
    const { servicio, usuarios } = prepararPrueba();
    usuarios.buscarPorEmailConGoogleSub.mockResolvedValue(null);
    await expect(
      servicio.iniciarSesionConGoogle('token'),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(usuarios.registrarGmailSiNoExiste).not.toHaveBeenCalled();
  });

  it('vincula el sub de un usuario activo existente y emite el JWT local', async () => {
    const verificacion = responderGoogle({
      sub: 'google-id',
      email: 'existente@gmail.com',
      email_verified: true,
    });
    const { servicio, usuarios, jwt } = prepararPrueba();
    await expect(
      servicio.iniciarSesionConGoogle('token'),
    ).resolves.toMatchObject({
      accessToken: 'jwt-local',
      tokenType: 'Bearer',
      expiresIn: 900,
    });
    expect(verificacion).toHaveBeenCalledWith({
      idToken: 'token',
      audience: 'cliente.apps.googleusercontent.com',
    });
    expect(usuarios.vincularGoogle).toHaveBeenCalledWith(
      usuarioBase.id,
      'google-id',
    );
    expect(jwt.signAsync).toHaveBeenCalledWith({
      sub: usuarioBase.id,
      email: usuarioBase.email,
      esSuperadministrador: false,
    });
  });

  it('rechaza usuarios bloqueados aunque el sub esté vinculado', async () => {
    responderGoogle({
      sub: 'google-id',
      email: 'existente@gmail.com',
      email_verified: true,
    });
    const { servicio, usuarios } = prepararPrueba();
    usuarios.buscarPorGoogleSub.mockResolvedValue({
      ...usuarioBase,
      estado: EstadoUsuario.BLOQUEADO,
    });
    await expect(
      servicio.iniciarSesionConGoogle('token'),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('no reemplaza un sub vinculado a una cuenta diferente', async () => {
    responderGoogle({
      sub: 'nuevo-google-id',
      email: 'existente@gmail.com',
      email_verified: true,
    });
    const { servicio, usuarios } = prepararPrueba();
    usuarios.buscarPorEmailConGoogleSub.mockResolvedValue({
      ...usuarioBase,
      googleSub: 'otro-google-id',
    });
    await expect(
      servicio.iniciarSesionConGoogle('token'),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(usuarios.vincularGoogle).not.toHaveBeenCalled();
  });

  it('rechaza contraseña local en una cuenta creada únicamente con Google', async () => {
    const { servicio, usuarios } = prepararPrueba();
    usuarios.buscarPorEmailParaAutenticacion.mockResolvedValue({
      ...usuarioBase,
      passwordHash: null,
    });
    await expect(
      servicio.iniciarSesion({
        email: usuarioBase.email,
        password: 'ClaveE2E-2026',
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    usuarios.buscarPorIdParaAutenticacion.mockResolvedValue({
      ...usuarioBase,
      passwordHash: null,
    });
    await expect(
      servicio.cambiarPassword(usuarioBase.id, {
        passwordActual: 'ClaveE2E-2026',
        passwordNueva: 'NuevaClaveSegura-2026',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
