package dev.anyagent.companion

import java.net.HttpURLConnection
import java.net.URL
import org.json.JSONObject

/**
 * Lightweight Android/JVM HTTP client for AnyAgent Operator Console REST API.
 */
class AnyAgentClient(
    private val baseUrl: String,
    private val sessionCookie: String? = null,
) {
    fun fetchOverview(): JSONObject {
        val conn = (URL("${baseUrl.trimEnd('/')}/api/overview").openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            sessionCookie?.let { setRequestProperty("Cookie", it) }
        }
        return JSONObject(conn.inputStream.bufferedReader().readText())
    }

    fun decideApproval(taskId: String, decision: String): JSONObject {
        val conn = (URL("${baseUrl.trimEnd('/')}/api/approvals/$taskId/$decision").openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            doOutput = true
            setRequestProperty("X-AnyAgent-CSRF", "1")
            setRequestProperty("Content-Type", "application/json")
            sessionCookie?.let { setRequestProperty("Cookie", it) }
        }
        conn.outputStream.use { it.write("{}".toByteArray(Charsets.UTF_8)) }
        return JSONObject(conn.inputStream.bufferedReader().readText())
    }

    fun launchTask(agent: String = "route", intent: String): JSONObject {
        val conn = (URL("${baseUrl.trimEnd('/')}/api/tasks").openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            doOutput = true
            setRequestProperty("X-AnyAgent-CSRF", "1")
            setRequestProperty("Content-Type", "application/json")
            sessionCookie?.let { setRequestProperty("Cookie", it) }
        }
        val payload = JSONObject().put("agent", agent).put("intent", intent).toString()
        conn.outputStream.use { it.write(payload.toByteArray(Charsets.UTF_8)) }
        return JSONObject(conn.inputStream.bufferedReader().readText())
    }
}
