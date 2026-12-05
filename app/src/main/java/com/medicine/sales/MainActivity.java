package com.medicine.sales;

import android.app.Activity;
import android.app.AlertDialog;
import android.os.Bundle;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.view.View;
import android.content.SharedPreferences;
import android.graphics.Color;

public class MainActivity extends Activity {
    private WebView web;
    private SharedPreferences prefs;
    private static final String DEFAULT_URL = "";
    @Override public void onCreate(Bundle b) {
        super.onCreate(b);
        prefs = getSharedPreferences("app", MODE_PRIVATE);
        String url = prefs.getString("server_url", DEFAULT_URL);
        if (url.isEmpty()) showServerDialog();
        else openApp(url);
    }
    private void showServerDialog() {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(32,24,32,8);
        TextView label = new TextView(this);
        label.setText("أدخل رابط الخادم الذي يفتح النظام في المتصفح (يبدأ بـ https://)");
        box.addView(label);
        EditText input = new EditText(this);
        input.setSingleLine(true);
        input.setHint("https://example.trycloudflare.com");
        input.setText(prefs.getString("server_url",""));
        box.addView(input);
        new AlertDialog.Builder(this)
            .setTitle("إعداد نظام مبيعات الأدوية")
            .setView(box)
            .setCancelable(false)
            .setPositiveButton("حفظ وفتح", (d,w) -> {
                String url=input.getText().toString().trim();
                if (!url.startsWith("https://")) { showServerDialog(); return; }
                prefs.edit().putString("server_url", url.replaceAll("/+$","")).apply();
                openApp(url);
            })
            .setNeutralButton("تغيير الرابط لاحقاً", null)
            .show();
    }
    private void openApp(String url) {
        web = new WebView(this);
        WebSettings s=web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        web.setWebViewClient(new WebViewClient());
        web.setWebChromeClient(new WebChromeClient());
        setContentView(web);
        web.loadUrl(url);
        web.setOnLongClickListener(v -> { showChangeDialog(); return true; });
    }
    private void showChangeDialog() {
        EditText input=new EditText(this);
        input.setSingleLine(true);
        input.setText(prefs.getString("server_url",""));
        new AlertDialog.Builder(this).setTitle("تغيير رابط الخادم")
            .setView(input).setNegativeButton("إلغاء",null)
            .setPositiveButton("حفظ", (d,w)->{
                String u=input.getText().toString().trim();
                if(u.startsWith("https://")) {
                    prefs.edit().putString("server_url",u.replaceAll("/+$","")).apply();
                    web.loadUrl(u);
                }
            }).show();
    }
    @Override public void onBackPressed() {
        if(web!=null && web.canGoBack()) web.goBack(); else super.onBackPressed();
    }
}
