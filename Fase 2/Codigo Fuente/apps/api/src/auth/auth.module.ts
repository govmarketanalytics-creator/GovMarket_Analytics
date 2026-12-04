import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { UsuariosModule } from '../usuarios/usuarios.module';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { SuperadministradorGuard } from './guards/superadministrador.guard';

@Module({
  imports: [
    ConfigModule,
    UsuariosModule,
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => {
        const issuer = configService.getOrThrow<string>('JWT_ISSUER');
        const audience = configService.getOrThrow<string>('JWT_AUDIENCE');

        return {
          secret: configService.getOrThrow<string>('JWT_SECRET'),
          signOptions: {
            expiresIn: configService.getOrThrow<number>(
              'JWT_EXPIRES_IN_SECONDS',
            ),
            issuer,
            audience,
          },
          verifyOptions: {
            issuer,
            audience,
          },
        };
      },
    }),
  ],
  controllers: [AuthController],
  providers: [AuthService, JwtAuthGuard, SuperadministradorGuard],
  exports: [AuthService, JwtModule, JwtAuthGuard, SuperadministradorGuard],
})
export class AuthModule {}
