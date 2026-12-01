package com.norteparanegocios.ntbvendas.printer

import android.content.Context
import android.os.Build
import android.util.Base64
import android.print.PrintAttributes
import android.print.PrintManager
import android.webkit.WebView
import android.webkit.WebViewClient
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.net.InetSocketAddress
import java.net.Socket
import java.util.concurrent.Executors

// Ponto único de decisão "qual impressora este aparelho tem": olha
// Build.MANUFACTURER (Sunmi sempre reporta "SUNMI" aqui, confirmado na
// documentação pública do SDK) e cai pro Bluetooth genérico como
// fallback universal — nunca falha em silêncio: se nenhum driver está
// disponível, `getStatus()` diz isso explicitamente ("unsupported"), a
// tela de configuração de impressora mostra essa string pro lojista em
// vez de simplesmente não imprimir sem explicação nenhuma.
@CapacitorPlugin(name = "NtbPrinter")
class NtbPrinterPlugin : Plugin() {

    private fun driverAtivo(): PrinterDriver {
        val fabricante = Build.MANUFACTURER.uppercase()
        val candidatos: List<PrinterDriver> = listOf(
            SunmiDriver(context),
            // Bluetooth genérico é sempre candidato, mas só "disponível"
            // se existir um dispositivo pareado — ver Task 6.
            BluetoothEscPosDriver(context),
        )
        // Primeiro que responder isAvailable()=true vence. Sunmi primeiro
        // na lista de propósito: um Sunmi também pode ter impressora
        // Bluetooth pareada por engano/teste, e a impressora EMBUTIDA é
        // sempre a certa nesse aparelho.
        return candidatos.firstOrNull { it.isAvailable() }
            ?: PartnerDriverStub(fabricante)
    }

    @PluginMethod
    fun getStatus(call: PluginCall) {
        val driver = driverAtivo()
        val result = JSObject()
        result.put("driver", driver.nome)
        result.put("manufacturer", Build.MANUFACTURER)
        result.put("available", driver.isAvailable())
        call.resolve(result)
    }

    @PluginMethod
    fun printText(call: PluginCall) {
        val texto = call.getString("text")
        if (texto == null) {
            call.reject("Parametro 'text' ausente.")
            return
        }
        val driver = driverAtivo()
        val resultado = driver.printText(texto)
        val json = JSObject()
        if (resultado.isSuccess) {
            json.put("success", true)
        } else {
            json.put("success", false)
            json.put("message", resultado.exceptionOrNull()?.message ?: "Falha desconhecida no driver ${driver.nome}.")
        }
        call.resolve(json)
    }

    // Janela de impressão do próprio Android (escolher impressora, salvar em PDF,
    // impressoras de rede/Wi-Fi Direct): usada quando NENHUM driver do app serve e a
    // pessoa pediu pra imprimir na mão. É o equivalente, no celular, da janela normal
    // de imprimir do Windows/Mac.
    private var webViewDeImpressao: WebView? = null

    @PluginMethod
    fun printDialog(call: PluginCall) {
        val html = call.getString("html")
        if (html.isNullOrBlank()) { call.reject("Parametro 'html' ausente."); return }
        val titulo = call.getString("title") ?: "Norte Vendas"
        activity.runOnUiThread {
            try {
                val web = WebView(activity)
                webViewDeImpressao = web
                web.webViewClient = object : WebViewClient() {
                    override fun onPageFinished(view: WebView, url: String?) {
                        try {
                            val pm = activity.getSystemService(Context.PRINT_SERVICE) as PrintManager
                            pm.print(titulo, view.createPrintDocumentAdapter(titulo), PrintAttributes.Builder().build())
                            val r = JSObject(); r.put("success", true); call.resolve(r)
                        } catch (e: Exception) {
                            call.reject(e.message ?: "Falha ao abrir a janela de impressao.")
                        }
                    }
                }
                web.loadDataWithBaseURL(null, html, "text/html", "UTF-8", null)
            } catch (e: Exception) {
                call.reject(e.message ?: "Falha ao preparar a impressao.")
            }
        }
    }

    // Impressora térmica de REDE (porta 9100, RAW), 01/12/2026: o tablet/celular imprime direto, sem o computador.
    // Uma conexão por chamada, numa fila de UMA thread (nunca duas conexões ao mesmo tempo nesta impressora a partir
    // deste aparelho, nunca rajada). `conectou=false` = a conexão nem abriu (o trabalho pode ir para outro aparelho).
    // `enviou=true` assim que os bytes saíram: um erro depois disso (impressora barata
    // que derruba a conexão em vez de fechar) conta como impresso, para o papel não sair duas vezes (mesma regra do
    // app do Windows, desktop/electron/print-engine.js printViaNetwork).
    private val filaTcp = Executors.newSingleThreadExecutor()

    @PluginMethod
    fun sendTcp(call: PluginCall) {
        val ip = call.getString("ip")
        val porta = call.getInt("port") ?: 9100
        val b64 = call.getString("base64")
        val timeout = (call.getInt("timeoutMs") ?: 5000).coerceIn(500, 15000)
        if (ip.isNullOrBlank() || b64 == null) { call.reject("Parametros 'ip' e 'base64' sao obrigatorios."); return }
        filaTcp.execute {
            val r = JSObject()
            var enviou = false
            var conectou = false
            try {
                val bytes = Base64.decode(b64, Base64.DEFAULT)
                Socket().use { s ->
                    s.connect(InetSocketAddress(ip, porta), timeout)
                    conectou = true
                    s.soTimeout = timeout
                    s.getOutputStream().apply { write(bytes); flush() }
                    enviou = true
                    try { s.shutdownOutput() } catch (_: Exception) {}
                }
                r.put("ok", true); r.put("enviou", true); r.put("conectou", true)
            } catch (e: Exception) {
                r.put("ok", false); r.put("enviou", enviou); r.put("conectou", conectou)
                r.put("erro", e.message ?: e.javaClass.simpleName)
            }
            call.resolve(r)
        }
    }
}
