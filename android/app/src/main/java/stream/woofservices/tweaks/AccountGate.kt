package stream.woofservices.tweaks

import android.content.Intent
import android.net.Uri
import android.os.SystemClock
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.isActive
import kotlinx.coroutines.withContext

@Composable
fun AccountGate(engine: TweakEngine, changed: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var attempt by remember { mutableStateOf<Account.Login?>(null) }
    var busy by remember { mutableStateOf(false) }
    var message by remember { mutableStateOf(Account.error) }
    LaunchedEffect(attempt) {
        val login = attempt ?: return@LaunchedEffect
        val loginContext = kotlin.coroutines.coroutineContext
        while (SystemClock.elapsedRealtime() < login.expiresAt) {
            delay(3000)
            val status = runCatching { withContext(Dispatchers.IO) { Account.poll(ctx, login) { attempt === login && loginContext.isActive } } }.getOrDefault("pending")
            if (status == "approved") { message = if (Account.authenticated()) "Signed in." else Account.error ?: "Signed in. Checking your account…"; attempt = null; changed(); return@LaunchedEffect }
            if (status == "denied" || status == "expired") { message = "Sign-in $status. Please try again."; attempt = null; return@LaunchedEffect }
        }
        message = "The code expired. Please try again."; attempt = null
    }
    val outlined = ButtonDefaults.outlinedButtonColors(contentColor = Ink)
    LazyColumn(
        Modifier.fillMaxSize(),
        contentPadding = PaddingValues(horizontal = 24.dp, vertical = 40.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        item { PawMark() }
        item { Text("YOUR WOOF ACCOUNT", color = Brand, fontSize = 12.sp, fontWeight = FontWeight.Bold, letterSpacing = 1.2.sp) }
        item { Text("Sign in", color = Ink, fontWeight = FontWeight.Bold, fontSize = 34.sp, letterSpacing = (-0.5).sp) }
        item {
            Text(
                "Woof Tweaks is free with your Woof account. Your browser opens woof-services.stream: approve the code there and you're done. This phone stays signed in.",
                color = Muted, fontSize = 15.sp, textAlign = TextAlign.Center, lineHeight = 21.sp,
            )
        }
        val status = attempt?.let { "Approve code ${it.code} in your browser." } ?: message
        if (status != null) item {
            Text(status, color = if (attempt != null) Brand else Warn, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center,
                modifier = Modifier.fillMaxWidth().background(if (attempt != null) BrandSoft else WarnSoft, RoundedCornerShape(12.dp)).padding(12.dp))
        }
        item { Spacer(Modifier.height(4.dp)) }
        item {
            Button(enabled = !busy, onClick = {
                if (attempt != null) { attempt = null; message = "Sign-in cancelled." }
                else scope.launch {
                    busy = true
                    runCatching { withContext(Dispatchers.IO) { Account.begin(ctx) } }.onSuccess { login ->
                        attempt = login
                        runCatching { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(login.url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
                    }.onFailure { message = "Couldn't open sign-in. Check your connection and try again." }
                    busy = false
                }
            }, modifier = Modifier.fillMaxWidth().height(54.dp), shape = RoundedCornerShape(14.dp),
                colors = ButtonDefaults.buttonColors(containerColor = Brand)) {
                Text(if (attempt != null) "Cancel sign-in" else "Continue in browser", fontWeight = FontWeight.Bold, fontSize = 16.sp)
            }
        }
        item {
            OutlinedButton(enabled = !busy, onClick = { scope.launch { busy = true; withContext(Dispatchers.IO) { Account.refresh(ctx) }; message = Account.error ?: if (Account.authenticated()) "Signed in." else "Please sign in."; changed(); busy = false } },
                modifier = Modifier.fillMaxWidth().height(50.dp), shape = RoundedCornerShape(14.dp), border = BorderStroke(1.dp, Line), colors = outlined) { Text("I've already approved it") }
        }
        item {
            TextButton(onClick = {
                engine.endSession()
                var failed = 0
                Tweaks.all.filter { engine.isApplied(it) }.forEach { if (engine.revert(it) != null) failed++ }
                message = if (failed == 0) "Your phone's original settings are back." else "$failed changes still need Android permission to restore. Your backups are kept."
                changed()
            }) { Text("Undo all changes (works signed out)", color = Muted) }
        }
        item { TextButton(onClick = { runCatching { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(Net.SITE + "/support")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } }) { Text("Help & support", color = Muted) } }
    }
}
