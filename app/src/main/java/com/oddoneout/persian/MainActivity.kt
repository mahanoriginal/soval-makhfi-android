package com.oddoneout.persian

import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.webkit.ValueCallback
import android.webkit.WebChromeClient.FileChooserParams
import android.os.Build
import android.os.Bundle
import android.os.VibrationEffect
import android.os.Vibrator
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import org.json.JSONArray
import org.json.JSONObject

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private var gameServer: GameServer? = null
    private var fileChooserCallback: ValueCallback<Array<Uri>>? = null
    private var serverPort = 8080

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        webView = WebView(this)
        webView.setBackgroundColor(0xFF0B0F1A.toInt())
        setContentView(webView)

        val settings = webView.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.allowFileAccess = true
        settings.allowFileAccessFromFileURLs = true
        settings.allowUniversalAccessFromFileURLs = true
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
        settings.cacheMode = WebSettings.LOAD_NO_CACHE

        webView.webViewClient = WebViewClient()
        webView.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?
            ): Boolean {
                fileChooserCallback?.onReceiveValue(null)
                fileChooserCallback = filePathCallback
                val intent = Intent(Intent.ACTION_GET_CONTENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                    putExtra(Intent.EXTRA_MIME_TYPES, arrayOf("application/json", "text/plain"))
                }
                return try {
                    @Suppress("DEPRECATION")
                    startActivityForResult(Intent.createChooser(intent, "انتخاب فایل سوال‌ها"), 1001)
                    true
                } catch (_: Exception) {
                    fileChooserCallback = null
                    false
                }
            }
        }
        webView.addJavascriptInterface(AndroidBridge(), "AndroidBridge")

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                webView.evaluateJavascript(
                    "if (window.handleAndroidBack) { window.handleAndroidBack(); } else { 'EXIT'; }"
                ) { result ->
                    if (result == "\"EXIT\"" || result == "null") {
                        finish()
                    }
                }
            }
        })

        webView.loadUrl("file:///android_asset/www/index.html")
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == 1001) {
            val uri = if (resultCode == RESULT_OK) data?.data else null
            fileChooserCallback?.onReceiveValue(if (uri != null) arrayOf(uri) else null)
            fileChooserCallback = null
        }
    }

    override fun onDestroy() {
        super.onDestroy()
        try {
            gameServer?.stop()
            gameServer = null
        } catch (_: Exception) {
        }
    }

    inner class AndroidBridge {

        @JavascriptInterface
        fun startHostServer(): String {
            return try {
                gameServer?.stop()
                gameServer = null
                // Port 8080 may still be held (other game app hosting, or TIME_WAIT
                // after a previous room): walk up until one binds.
                var server: GameServer? = null
                var lastError: Exception? = null
                for (candidate in 8080..8099) {
                    try {
                        val attempt = GameServer(applicationContext, candidate)
                        attempt.start()
                        server = attempt
                        serverPort = candidate
                        break
                    } catch (e: Exception) {
                        lastError = e
                    }
                }
                if (server == null) throw lastError ?: Exception("Could not start local server.")
                gameServer = server
                val ips = NetworkUtils.getLocalIpAddresses()
                val primaryIp = ips.firstOrNull() ?: "192.168.43.1"
                val url = "http://$primaryIp:$serverPort"
                val qrSvg = NetworkUtils.generateQrSvg(url)
                val ipsJson = JSONArray()
                ips.forEach { ipsJson.put(it) }
                JSONObject()
                    .put("ok", true)
                    .put("port", serverPort)
                    .put("primaryIp", primaryIp)
                    .put("url", url)
                    .put("ips", ipsJson)
                    .put("roomCode", server.getRoomCode())
                    .put("qrSvg", qrSvg)
                    .toString()
            } catch (e: Exception) {
                JSONObject()
                    .put("ok", false)
                    .put("error", e.message ?: "راه‌اندازی سرور محلی ناموفق بود.")
                    .toString()
            }
        }

        @JavascriptInterface
        fun stopHostServer(): String {
            return try {
                gameServer?.stop()
                gameServer = null
                JSONObject().put("ok", true).toString()
            } catch (e: Exception) {
                JSONObject().put("ok", false).put("error", e.message ?: "").toString()
            }
        }

        @JavascriptInterface
        fun getNetworkInfo(): String {
            val ips = NetworkUtils.getLocalIpAddresses()
            val primaryIp = ips.firstOrNull() ?: "192.168.43.1"
            val url = "http://$primaryIp:$serverPort"
            val qrSvg = NetworkUtils.generateQrSvg(url)
            val ipsJson = JSONArray()
            ips.forEach { ipsJson.put(it) }
            return JSONObject()
                .put("primaryIp", primaryIp)
                .put("url", url)
                .put("ips", ipsJson)
                .put("qrSvg", qrSvg)
                .put("serverRunning", gameServer != null)
                .toString()
        }

        @JavascriptInterface
        fun copyToClipboard(text: String) {
            runOnUiThread {
                val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                cm.setPrimaryClip(ClipData.newPlainText("soval-makhfi", text))
            }
        }

        @JavascriptInterface
        fun shareText(text: String) {
            runOnUiThread {
                val intent = Intent(Intent.ACTION_SEND).apply {
                    type = "text/plain"
                    putExtra(Intent.EXTRA_TEXT, text)
                }
                startActivity(Intent.createChooser(intent, "اشتراک‌گذاری سوال‌ها"))
            }
        }

        @JavascriptInterface
        fun vibrate(ms: Long) {
            try {
                val vibrator = getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator ?: return
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    vibrator.vibrate(VibrationEffect.createOneShot(ms, VibrationEffect.DEFAULT_AMPLITUDE))
                } else {
                    @Suppress("DEPRECATION")
                    vibrator.vibrate(ms)
                }
            } catch (_: Exception) {
            }
        }
    }
}
