package ru.homebudget.finkeeper

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.Composable
import androidx.compose.ui.tooling.preview.Preview
import java.lang.ref.WeakReference

internal object AndroidCurrentActivityHolder {
    private var ref: WeakReference<Activity>? = null

    val currentActivity: Activity?
        get() = ref?.get()?.takeUnless { it.isFinishing || it.isDestroyed }

    fun attach(activity: Activity) {
        ref = WeakReference(activity)
    }

    fun detach(activity: Activity) {
        if (ref?.get() === activity) {
            ref = null
        }
    }
}

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        AndroidCurrentActivityHolder.attach(this)

        setContent {
            App()
        }
    }

    override fun onResume() {
        super.onResume()
        AndroidCurrentActivityHolder.attach(this)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
    }

    override fun onDestroy() {
        AndroidCurrentActivityHolder.detach(this)
        super.onDestroy()
    }
}

@Preview
@Composable
fun AppAndroidPreview() {
    App()
}