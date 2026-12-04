import { ConflictException, HttpException } from "@nestjs/common";
import type { ConfigService } from "@nestjs/config";
import type { JwtService } from "@nestjs/jwt";
import * as argon2 from "argon2";
import { QueryFailedError } from "typeorm";
import { describe, expect, it, vi } from "vitest";
import {
  EstadoUsuario,
  type Usuario,
} from "../usuarios/entities/usuario.entity";
import type { UsuariosService } from "../usuarios/usuarios.service";
import { AuthService } from "./auth.service";
import { registrarUsuarioSchema } from "./dto/registrar-usuario.dto";

const datos = {
  nombres: "Cuenta",
  apellidoPaterno: "Manual",
  email: "manual@example.com",
  password: "Una frase segura para GMA 2026",
  confirmarPassword: "Una frase segura para GMA 2026",
};

function preparar() {
  const usuarios = {
    buscarPorEmailConGoogleSub: vi.fn().mockResolvedValue(null),
    registrarConPassword: vi.fn().mockImplementation(
      async (registro) =>
        ({
          ...registro,
          id: "00000000-0000-4000-8000-000000000123",
          googleSub: null,
          esSuperadministrador: false,
          correoVerificado: false,
          estado: EstadoUsuario.ACTIVO,
        }) as Usuario,
    ),
  };
  const jwt = { signAsync: vi.fn().mockResolvedValue("jwt-registro") };
  const servicio = new AuthService(
    usuarios as unknown as UsuariosService,
    jwt as unknown as JwtService,
    { getOrThrow: () => 900 } as unknown as ConfigService,
  );
  return { servicio, usuarios, jwt };
}

describe("Registro manual: validación", () => {
  it("normaliza nombres y correo sin modificar la contraseña", () => {
    const validado = registrarUsuarioSchema.parse({
      ...datos,
      nombres: " Cuenta ",
      email: " Manual@Example.COM ",
    });
    expect(validado.email).toBe("manual@example.com");
    expect(validado.nombres).toBe("Cuenta");
    expect(validado.password).toBe(datos.password);
  });

  it.each([
    { nombres: "  " },
    { apellidoPaterno: "  " },
    { email: "no-es-correo" },
    { password: "corta", confirmarPassword: "corta" },
    { password: "x".repeat(129), confirmarPassword: "x".repeat(129) },
    { confirmarPassword: "Una frase diferente a la anterior" },
    { esSuperadministrador: true },
    { correoVerificado: true },
    { estado: "activo" },
    { googleSub: "sub-ajeno" },
    { empresaId: "ajena" },
    { rol: "administrador" },
    { plan: "premium" },
  ])("rechaza datos inválidos o campos de privilegio: %j", (cambio) => {
    expect(
      registrarUsuarioSchema.safeParse({ ...datos, ...cambio }).success,
    ).toBe(false);
  });
});

describe("AuthService: registro manual", () => {
  it("genera hash Argon2id, omite la confirmación y entrega sólo la sesión", async () => {
    const { servicio, usuarios, jwt } = preparar();
    const respuesta = await servicio.registrarUsuario(datos);
    expect(respuesta).toEqual({
      accessToken: "jwt-registro",
      tokenType: "Bearer",
      expiresIn: 900,
    });
    const [registro] = usuarios.registrarConPassword.mock.calls[0];
    expect(registro.passwordHash).toMatch(/^\$argon2id\$/);
    expect(await argon2.verify(registro.passwordHash, datos.password)).toBe(
      true,
    );
    expect(registro).not.toHaveProperty("password");
    expect(registro).not.toHaveProperty("confirmarPassword");
    expect(registro.apellidoMaterno).toBeNull();
    expect(jwt.signAsync).toHaveBeenCalledWith(
      expect.objectContaining({ esSuperadministrador: false }),
    );
  });

  it("rechaza correo existente sin cambiar su contraseña ni entregar una sesión", async () => {
    const { servicio, usuarios, jwt } = preparar();
    usuarios.buscarPorEmailConGoogleSub.mockResolvedValue({
      id: "existente",
      googleSub: "google-original",
    });
    await expect(servicio.registrarUsuario(datos)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(usuarios.registrarConPassword).not.toHaveBeenCalled();
    expect(jwt.signAsync).not.toHaveBeenCalled();
  });

  it("traduce una colisión concurrente de la restricción única en HTTP 409", async () => {
    const { servicio, usuarios, jwt } = preparar();
    usuarios.registrarConPassword.mockRejectedValue(
      new QueryFailedError(
        "",
        [],
        Object.assign(new Error("duplicado"), { code: "23505" }),
      ),
    );
    await expect(servicio.registrarUsuario(datos)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(jwt.signAsync).not.toHaveBeenCalled();
  });

  it("no convierte otros errores de base de datos en registros exitosos", async () => {
    const { servicio, usuarios, jwt } = preparar();
    usuarios.registrarConPassword.mockRejectedValue(
      new Error("base no disponible"),
    );
    await expect(servicio.registrarUsuario(datos)).rejects.toThrow(
      "base no disponible",
    );
    expect(jwt.signAsync).not.toHaveBeenCalled();
  });

  it("limita ráfagas por instancia y permite reintentar tras un minuto", async () => {
    const { servicio, usuarios } = preparar();
    usuarios.buscarPorEmailConGoogleSub.mockResolvedValue({ id: "existente" });
    const reloj = vi.spyOn(Date, "now").mockReturnValue(100_000);
    try {
      for (let i = 0; i < 20; i += 1) {
        await expect(servicio.registrarUsuario(datos)).rejects.toBeInstanceOf(
          ConflictException,
        );
      }
      await expect(servicio.registrarUsuario(datos)).rejects.toMatchObject({
        status: 429,
      });
      reloj.mockReturnValue(160_001);
      await expect(servicio.registrarUsuario(datos)).rejects.toBeInstanceOf(
        ConflictException,
      );
    } finally {
      reloj.mockRestore();
    }
  });

  it("limita a dos registros simultáneos y libera el cupo al fallar", async () => {
    const { servicio, usuarios } = preparar();
    let liberar!: (valor: unknown) => void;
    usuarios.buscarPorEmailConGoogleSub.mockReturnValue(
      new Promise((resolve) => {
        liberar = resolve;
      }),
    );
    const primero = servicio
      .registrarUsuario(datos)
      .catch((error: unknown) => error);
    const segundo = servicio
      .registrarUsuario(datos)
      .catch((error: unknown) => error);
    await expect(servicio.registrarUsuario(datos)).rejects.toBeInstanceOf(
      HttpException,
    );
    liberar({ id: "existente" });
    await Promise.all([primero, segundo]);
    usuarios.buscarPorEmailConGoogleSub.mockResolvedValue(null);
    await expect(servicio.registrarUsuario(datos)).resolves.toHaveProperty(
      "accessToken",
    );
  });
});
