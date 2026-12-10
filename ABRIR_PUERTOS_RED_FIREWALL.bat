@echo off
title HABILITAR PUERTOS RED MULTICAJA Y AUTO-IP NEXUS POS (3008 TCP / 3009 UDP)
color 0b
net session >nul 2>&1
if %errorLevel% neq 0 (
    echo.
    echo [ERROR] POR FAVOR, EJECUTA ESTE ARCHIVO DANDO CLIC DERECHO
    echo         Y SELECCIONANDO "EJECUTAR COMO ADMINISTRADOR".
    echo.
    pause
    exit
)

echo.
echo =======================================================
echo   HABILITANDO PUERTOS EN FIREWALL PARA NEXUS POS RED
echo =======================================================
echo.

echo [+] Eliminando reglas antiguas si existen...
netsh advfirewall firewall delete rule name="TITAN_POS_3000" >nul 2>&1
netsh advfirewall firewall delete rule name="TITAN_POS_3001" >nul 2>&1
netsh advfirewall firewall delete rule name="NEXUS_POS_3008" >nul 2>&1
netsh advfirewall firewall delete rule name="NEXUS_POS_UDP_3009" >nul 2>&1
netsh advfirewall firewall delete rule name="NEXUS_POS_MDNS_5353" >nul 2>&1

echo [+] Habilitando Puerto TCP 3008 (Servidor Central Ventas, Inventario y Kardex)...
netsh advfirewall firewall add rule name="NEXUS_POS_3008" dir=in action=allow protocol=TCP localport=3008 profile=any enable=yes

echo [+] Habilitando Puerto UDP 3009 (Deteccion Automatica de IP en Cajas 2-10 y Celular)...
netsh advfirewall firewall add rule name="NEXUS_POS_UDP_3009" dir=in action=allow protocol=UDP localport=3009 profile=any enable=yes
netsh advfirewall firewall add rule name="NEXUS_POS_UDP_3009" dir=out action=allow protocol=UDP localport=3009 profile=any enable=yes

echo [+] Habilitando Puerto UDP 5353 (Nombre Fijo nexuspos.local en Wi-Fi)...
netsh advfirewall firewall add rule name="NEXUS_POS_MDNS_5353" dir=in action=allow protocol=UDP localport=5353 profile=any enable=yes

echo [+] Habilitando Puertos TCP 3000 y 3001 (Compatibilidad)...
netsh advfirewall firewall add rule name="TITAN_POS_3000" dir=in action=allow protocol=TCP localport=3000 profile=any enable=yes
netsh advfirewall firewall add rule name="TITAN_POS_3001" dir=in action=allow protocol=TCP localport=3001 profile=any enable=yes

echo.
echo =======================================================
echo   [OK] PUERTOS Y RADAR AUTO-IP CONFIGURADOS CON EXITO
echo =======================================================
echo.
echo Tus Cajas 2 a 10 y tu Celular detectaran la Caja 1 en automatico aunque cambie la IP.
echo.
pause
