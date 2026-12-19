package com.lanova.host.server

import com.lanova.host.auth.AuthException
import com.lanova.host.auth.AuthService
import com.lanova.host.auth.Session
import com.lanova.host.auth.User
import com.lanova.host.auth.initials
import io.ktor.http.Cookie
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpMethod
import io.ktor.http.HttpStatusCode
import io.ktor.server.application.ApplicationCall
import io.ktor.server.request.header
import io.ktor.server.request.httpMethod
import io.ktor.server.request.receiveText
import io.ktor.server.response.header
import io.ktor.server.response.respond
import io.ktor.server.routing.Route
import io.ktor.server.routing.get
import io.ktor.server.routing.patch
import io.ktor.server.routing.put
import io.ktor.server.routing.post
import io.ktor.util.date.GMTDate
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.jsonObject
import java.security.MessageDigest
import kotlin.math.ceil

/** Session cookie (HttpOnly, SameSite=Strict), same name as the desktop host (ADR-14). */
const val SESSION_COOKIE = "lanova_session"
const val CSRF_HEADER = "X-Lanova-CSRF"

/** The authenticated caller of a request. */
class CallContext(val user: User, val session: Session, val token: String, val bearer: Boolean, val ip: String)

@Serializable data class RoleRef(val id: Long, val name: String)

@Serializable
data class AuthUserJson(
    val id: Long,
    val username: String,
    val displayName: String,
    val initials: String,
    val roles: List<RoleRef>,
    val permissions: List<String>,
    val accessLevel: String,
    val isRoot: Boolean,
    val scopes: List<String>,
)

@Serializable
data class CurrentUserJson(val name: String, val initials: String, val role: String, val accessLevel: String)

fun User.toJson() = AuthUserJson(
    id = id, username = username, displayName = name, initials = initials(name),
    roles = roles.map { RoleRef(it.id, it.name) }, permissions = permissions, accessLevel = accessLevel, isRoot = isRoot,
    scopes = scopes.map { if (it.kind == "all") "*" else it.path },
)

fun User.toCurrentUser() = CurrentUserJson(name, initials(name), roles.joinToString(", ") { it.name }, accessLevel)

val ApplicationCall.clientIp: String get() = request.local.remoteAddress

private fun JsonObject.str(k: String): String = (this[k] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: ""

private suspend fun ApplicationCall.jsonBody(): JsonObject? =
    runCatching { ApiJson.parseToJsonElement(receiveText()).jsonObject }.getOrNull()

suspend fun <T> ApplicationCall.respondModel(status: HttpStatusCode, ser: KSerializer<T>, v: T) =
    respondJson(status, ApiJson.encodeToString(ser, v))

private suspend fun ApplicationCall.respondObject(status: HttpStatusCode, fields: Map<String, JsonElement>) =
    respondJson(status, JsonObject(fields).toString())

private fun ApplicationCall.setSessionCookie(token: String) = response.cookies.append(
    Cookie(
        SESSION_COOKIE, token, maxAge = (AuthService.SESSION_TTL_MS / 1000).toInt(), path = "/", httpOnly = true,
        extensions = mapOf("SameSite" to "Strict"),
    ),
)

private fun ApplicationCall.clearSessionCookie() = response.cookies.append(
    Cookie(SESSION_COOKIE, "", maxAge = 0, expires = GMTDate.START, path = "/", httpOnly = true, extensions = mapOf("SameSite" to "Strict")),
)

private suspend fun ApplicationCall.respondLocked(retryAfterMs: Long, message: String) {
    val secs = ceil(retryAfterMs / 1000.0).toInt().coerceAtLeast(1)
    response.header(HttpHeaders.RetryAfter, secs.toString())
    respondObject(
        HttpStatusCode.TooManyRequests,
        mapOf("message" to JsonPrimitive(message), "code" to JsonPrimitive("locked"), "retryAfterSeconds" to JsonPrimitive(secs)),
    )
}

/**
 * Resolves the session (Bearer header or cookie) and checks CSRF for cookie-authenticated mutations.
 * Responds 401/403 itself and returns null when the request must stop.
 */
suspend fun ApplicationCall.authenticate(auth: AuthService): CallContext? {
    if (auth.isBlocked(clientIp)) {
        respondError(HttpStatusCode.Forbidden, "This device has been blocked by the administrator.", "blocked")
        return null
    }
    val authz = request.header(HttpHeaders.Authorization)
    val bearer = authz?.startsWith("Bearer ") == true
    val token = if (bearer) authz!!.removePrefix("Bearer ").trim() else request.cookies[SESSION_COOKIE]
    val (session, user) = try {
        auth.resolve(token)
    } catch (_: AuthException.Unauthenticated) {
        if (!bearer) clearSessionCookie()
        respondError(HttpStatusCode.Unauthorized, "Please sign in.", "unauthenticated")
        return null
    }
    val m = request.httpMethod
    if (!bearer && m != HttpMethod.Get && m != HttpMethod.Head) {
        val got = request.header(CSRF_HEADER).orEmpty().toByteArray()
        if (!MessageDigest.isEqual(got, session.csrfToken.toByteArray())) {
            respondError(HttpStatusCode.Forbidden, "The request could not be verified. Reload the page and try again.", "csrf")
            return null
        }
    }
    return CallContext(user, session, token!!, bearer, clientIp)
}

/** 403 unless the caller has [permission] (same body as the desktop host). */
suspend fun ApplicationCall.need(c: CallContext, permission: String): Boolean {
    if (c.user.can(permission)) return true
    respondObject(
        HttpStatusCode.Forbidden,
        mapOf(
            "message" to JsonPrimitive("You do not have permission for this action."),
            "code" to JsonPrimitive("forbidden"), "permission" to JsonPrimitive(permission),
        ),
    )
    return false
}

private fun authBody(user: User, csrf: String, token: String? = null): Map<String, JsonElement> = buildMap {
    put("user", ApiJson.encodeToJsonElement(user.toJson()))
    put("csrfToken", JsonPrimitive(csrf))
    if (token != null) put("token", JsonPrimitive(token))
}

/** `/api/auth/…` routes (docs/API.md "Authentication and access control"). */
fun Route.authRoutes(auth: AuthService, log: com.lanova.host.files.ActivityLog) {
    post("/auth/login") {
        if (auth.isBlocked(call.clientIp)) {
            return@post call.respondError(HttpStatusCode.Forbidden, "This device has been blocked by the administrator.", "blocked")
        }
        val body = call.jsonBody() ?: return@post call.respondError(HttpStatusCode.BadRequest, "Invalid request.", "invalid")
        try {
            val (user, session, token) = auth.login(body.str("username"), body.str("password"), call.clientIp, call.request.header(HttpHeaders.UserAgent).orEmpty())
            call.setSessionCookie(token)
            log.record(
                com.lanova.host.files.Act.LOGIN,
                com.lanova.host.files.Actor(user.id, user.name, call.clientIp, com.lanova.host.files.describeUA(session.userAgent)), "Signed in",
            )
            // The raw token is returned only to non-browser clients that ask for it; browsers keep it in the HttpOnly cookie.
            val cli = call.request.header("X-Lanova-Client") == "cli"
            call.respondObject(HttpStatusCode.OK, authBody(user, session.csrfToken, if (cli) token else ""))
        } catch (e: AuthException.Locked) {
            call.respondLocked(e.retryAfterMs, e.message!!)
        } catch (_: AuthException.InvalidCredentials) {
            val ua = call.request.header(HttpHeaders.UserAgent).orEmpty()
            log.record(com.lanova.host.files.Act.LOGIN_FAILED, com.lanova.host.files.Actor(null, body.str("username").take(120), call.clientIp, com.lanova.host.files.describeUA(ua)), "Failed sign-in")
            call.respondError(HttpStatusCode.Unauthorized, "Wrong username or password.", "invalid_credentials")
        }
    }

    authed(auth, "/auth/logout", HttpMethod.Post) { c ->
        auth.logout(c.token)
        clearSessionCookie()
        log.record(com.lanova.host.files.Act.LOGOUT, com.lanova.host.files.Actor(c.user.id, c.user.name, c.ip, com.lanova.host.files.describeUA(c.session.userAgent)), "Signed out")
        respond(HttpStatusCode.NoContent)
    }

    authed(auth, "/auth/me", HttpMethod.Get) { c -> respondObject(HttpStatusCode.OK, authBody(c.user, c.session.csrfToken)) }

    authed(auth, "/auth/me", HttpMethod.Patch) { c ->
        val body = jsonBody() ?: return@authed respondError(HttpStatusCode.BadRequest, "Invalid request.", "invalid")
        try {
            auth.updateProfile(c.user.id, body.str("displayName"))
        } catch (e: AuthException.Invalid) {
            return@authed respondError(HttpStatusCode.BadRequest, e.message!!, "invalid_" + e.field)
        }
        respondObject(HttpStatusCode.OK, authBody(auth.user(c.user.id)!!, c.session.csrfToken))
    }

    authed(auth, "/auth/password", HttpMethod.Post) { c ->
        val body = jsonBody() ?: return@authed respondError(HttpStatusCode.BadRequest, "Invalid request.", "invalid")
        // Wrong current passwords count as failed sign-ins (same lockout).
        auth.lockedForUser(c.user.username, c.ip).takeIf { it > 0 }?.let {
            return@authed respondLocked(it, "Too many attempts; try again later.")
        }
        try {
            auth.changeOwnPassword(c.user.id, body.str("currentPassword"), body.str("newPassword"), c.session.id)
            respond(HttpStatusCode.NoContent)
        } catch (_: AuthException.WrongPassword) {
            auth.recordFailure(c.user.username.lowercase() + "|" + c.ip)
            respondError(HttpStatusCode.BadRequest, "The current password is not correct.", "wrong_password")
        } catch (_: AuthException.WeakPassword) {
            respondError(HttpStatusCode.BadRequest, "The new password cannot be empty.", "weak_password")
        }
    }
}

/** Registers [handler] for [path]/[method] behind [authenticate]. */
fun Route.authed(auth: AuthService, path: String, method: HttpMethod, handler: suspend ApplicationCall.(CallContext) -> Unit) {
    val body: suspend io.ktor.server.routing.RoutingContext.() -> Unit = {
        call.authenticate(auth)?.let { c ->
            // Anything that may change files makes the saved size maps out of date.
            if (method != HttpMethod.Get) com.lanova.host.files.FolderSizeCache.clear()
            call.handler(c)
        }
    }
    when (method) {
        HttpMethod.Get -> get(path, body)
        HttpMethod.Post -> post(path, body)
        HttpMethod.Patch -> patch(path, body)
        HttpMethod.Put -> put(path, body)
        else -> error("unsupported method $method")
    }
}
