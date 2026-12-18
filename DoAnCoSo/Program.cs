using System.IO.Compression;
using DoAnCoSo.Data;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.AspNetCore.ResponseCompression;
using Microsoft.EntityFrameworkCore;
using Npgsql;

// Cho phép DateTime.Now hoạt động tương thích hoàn toàn với PostgreSQL (Railway)
AppContext.SetSwitch("Npgsql.EnableLegacyTimestampBehavior", true);

// Hỗ trợ chế độ CLI xuất snapshot dữ liệu từ SQL Server cục bộ để đưa lên cloud
if (args.Length >= 2 && args[0] == "--export-snapshot")
{
    var exportOutPath = args[1];
    var exportConn = args.Length >= 3
        ? args[2]
        : "Server=.\\SQLEXPRESS;Database=DoAnCoSoDB;Trusted_Connection=True;TrustServerCertificate=True;MultipleActiveResultSets=True;";
    await DoAnCoSo.Services.DbSnapshotService.ExportFromSqlServerAsync(exportConn, exportOutPath);
    return;
}

// ==========================================
// KHỞI TẠO BỘ DỰNG ỨNG DỤNG (WEBAPPLICATIONBUILDER)
// ==========================================
var builder = WebApplication.CreateBuilder(args);

// Hỗ trợ biến môi trường PORT động cho các nền tảng PaaS (Railway, Render, Fly.io...)
var portEnv = Environment.GetEnvironmentVariable("PORT");
if (!string.IsNullOrWhiteSpace(portEnv) && int.TryParse(portEnv, out var parsedPort))
{
    builder.WebHost.UseUrls($"http://0.0.0.0:{parsedPort}");
}

// Ẩn header Server của Kestrel để giảm lộ thông tin hạ tầng trên môi trường Web Public
builder.WebHost.ConfigureKestrel(options =>
{
    options.AddServerHeader = false;
});

// 1. Đăng ký dịch vụ MVC (Model-View-Controller)
builder.Services.AddControllersWithViews();

// 2. Cấu hình kết nối Cơ sở dữ liệu đa nền tảng:
//    - Tự động dùng PostgreSQL khi chạy trên Railway (biến DATABASE_URL hoặc chuỗi postgres://)
//    - Mặc định dùng SQL Server khi chạy local hoặc trên Windows/IIS hosting
var databaseUrl = Environment.GetEnvironmentVariable("DATABASE_URL")
                  ?? builder.Configuration["DATABASE_URL"];
var defaultConn = builder.Configuration.GetConnectionString("DefaultConnection") ?? string.Empty;

static string BuildNpgsqlConnectionString(string raw)
{
    if (raw.StartsWith("postgres://", StringComparison.OrdinalIgnoreCase)
        || raw.StartsWith("postgresql://", StringComparison.OrdinalIgnoreCase))
    {
        var uri = new Uri(raw);
        var userInfo = uri.UserInfo.Split(':', 2);
        var npgsqlBuilder = new NpgsqlConnectionStringBuilder
        {
            Host = uri.Host,
            Port = uri.Port > 0 ? uri.Port : 5432,
            Username = Uri.UnescapeDataString(userInfo[0]),
            Password = userInfo.Length > 1 ? Uri.UnescapeDataString(userInfo[1]) : string.Empty,
            Database = uri.AbsolutePath.TrimStart('/'),
            SslMode = SslMode.Prefer,
            Pooling = true,
            Timeout = 15,
            CommandTimeout = 30,
            IncludeErrorDetail = true
        };
        return npgsqlBuilder.ConnectionString;
    }
    return raw;
}

bool usePostgres = !string.IsNullOrWhiteSpace(databaseUrl)
    || defaultConn.StartsWith("postgres://", StringComparison.OrdinalIgnoreCase)
    || defaultConn.StartsWith("postgresql://", StringComparison.OrdinalIgnoreCase)
    || defaultConn.Contains("Host=", StringComparison.OrdinalIgnoreCase);

if (usePostgres)
{
    var pgConn = BuildNpgsqlConnectionString(!string.IsNullOrWhiteSpace(databaseUrl) ? databaseUrl : defaultConn);
    builder.Services.AddDbContext<ApplicationDbContext>(options =>
        options.UseNpgsql(pgConn));
}
else
{
    if (!string.IsNullOrWhiteSpace(defaultConn) && !defaultConn.Contains("TrustServerCertificate", StringComparison.OrdinalIgnoreCase))
    {
        defaultConn = defaultConn.TrimEnd(';') + ";TrustServerCertificate=True;";
    }
    builder.Services.AddDbContext<ApplicationDbContext>(options =>
        options.UseSqlServer(defaultConn));
}

// 3. Cấu hình Forwarded Headers cho Reverse Proxy (Nginx, Cloudflare, IIS, Docker, Railway/Render/Azure)
builder.Services.Configure<ForwardedHeadersOptions>(options =>
{
    options.ForwardedHeaders = ForwardedHeaders.XForwardedFor
                             | ForwardedHeaders.XForwardedProto
                             | ForwardedHeaders.XForwardedHost;
    options.KnownNetworks.Clear();
    options.KnownProxies.Clear();
});

// 4. Cấu hình HSTS (HTTP Strict Transport Security) chuẩn Production HTTPS (1 năm + IncludeSubDomains + Preload)
builder.Services.AddHsts(options =>
{
    options.Preload = true;
    options.IncludeSubDomains = true;
    options.MaxAge = TimeSpan.FromDays(365);
});

// 5. Cấu hình DataProtection lưu key bền vững để Cookie Session & AntiForgery không bị mất khi restart/deploy
var dataProtectionKeysPath = builder.Configuration["DataProtection:KeysPath"]
    ?? Path.Combine(builder.Environment.ContentRootPath, "App_Data", "DataProtection-Keys");
var dpBuilder = builder.Services.AddDataProtection()
    .SetApplicationName("FashionStore");
try
{
    Directory.CreateDirectory(dataProtectionKeysPath);
    dpBuilder.PersistKeysToFileSystem(new DirectoryInfo(dataProtectionKeysPath));
}
catch
{
    // Nếu môi trường shared hosting không cho ghi thư mục App_Data, dùng cấu hình DataProtection mặc định của máy chủ
}

// 6. Cấu hình nén phản hồi Brotli & Gzip qua HTTPS để tối ưu tốc độ tải trang
builder.Services.AddResponseCompression(options =>
{
    options.EnableForHttps = true;
    options.Providers.Add<BrotliCompressionProvider>();
    options.Providers.Add<GzipCompressionProvider>();
    options.MimeTypes = ResponseCompressionDefaults.MimeTypes.Concat(new[]
    {
        "image/svg+xml",
        "application/xml",
        "text/xml",
        "application/javascript",
        "text/css",
        "application/json",
        "application/wasm",
        "model/gltf-binary",
        "model/gltf+json",
        "image/vnd.radiance"
    });
});
builder.Services.Configure<BrotliCompressionProviderOptions>(options =>
{
    options.Level = CompressionLevel.Fastest;
});
builder.Services.Configure<GzipCompressionProviderOptions>(options =>
{
    options.Level = CompressionLevel.Fastest;
});

// 7. Cấu hình Session & AntiForgery Cookie bảo mật chuẩn HTTPS
builder.Services.AddSession(options =>
{
    options.IdleTimeout = TimeSpan.FromMinutes(30);
    options.Cookie.Name = ".FashionStore.Session";
    options.Cookie.HttpOnly = true;
    options.Cookie.IsEssential = true;
    options.Cookie.SameSite = SameSiteMode.Lax;
    options.Cookie.SecurePolicy = CookieSecurePolicy.SameAsRequest;
});

builder.Services.AddAntiforgery(options =>
{
    options.Cookie.Name = ".FashionStore.Antiforgery";
    options.Cookie.HttpOnly = true;
    options.Cookie.SameSite = SameSiteMode.Lax;
    options.Cookie.SecurePolicy = CookieSecurePolicy.SameAsRequest;
});

// 8. Đăng ký HttpContextAccessor, HttpClient và các Dịch vụ nghiệp vụ
builder.Services.AddHttpContextAccessor();
builder.Services.AddHttpClient();

builder.Services.AddHttpClient<DoAnCoSo.Services.GeminiService>(client =>
{
    client.Timeout = TimeSpan.FromMinutes(5);
});

builder.Services.AddHttpClient<DoAnCoSo.Services.VtonService>(client =>
{
    client.Timeout = TimeSpan.FromMinutes(2);
});

builder.Services.AddMemoryCache();
builder.Services.AddScoped<DoAnCoSo.Services.StorefrontCacheService>();
builder.Services.AddScoped<DoAnCoSo.Services.AbandonedCartService>();
builder.Services.AddScoped<DoAnCoSo.Services.LoyaltyService>();
builder.Services.AddScoped<DoAnCoSo.Services.AuditLogService>();
builder.Services.AddScoped<DoAnCoSo.Services.TryOnAdvisorService>();
builder.Services.AddScoped<DoAnCoSo.Services.GeminiTryOnService>();

// ==========================================
// XÂY DỰNG ỨNG DỤNG (BUILD WEB APPLICATION)
// ==========================================
var app = builder.Build();

// ==========================================
// CẤU HÌNH MIDDLEWARE PIPELINE (LUỒNG XỬ LÝ REQUEST)
// ==========================================

// Luôn xử lý Forwarded Headers đầu tiên để Request.Scheme (https) và RemoteIpAddress chính xác sau Reverse Proxy
app.UseForwardedHeaders();

if (!app.Environment.IsDevelopment())
{
    app.UseExceptionHandler("/Home/Error");
    app.UseHsts();
}

app.UseWhen(
    context => !context.Request.Path.StartsWithSegments("/health") && !context.Request.Path.StartsWithSegments("/api"),
    subApp => subApp.UseStatusCodePagesWithReExecute("/Home/HttpStatus", "?code={0}"));

// Bổ sung các HTTP Security Headers tiêu chuẩn cho Web HTTPS
app.Use(async (context, next) =>
{
    var headers = context.Response.Headers;
    headers.TryAdd("X-Content-Type-Options", "nosniff");
    headers.TryAdd("X-Frame-Options", "SAMEORIGIN");
    headers.TryAdd("Referrer-Policy", "strict-origin-when-cross-origin");
    headers.TryAdd("X-Permitted-Cross-Domain-Policies", "none");
    // Cho phép camera=(self) để tính năng Thử đồ ảo (Virtual Try-On) hoạt động trên HTTPS
    headers.TryAdd("Permissions-Policy", "camera=(self), microphone=(), geolocation=(), payment=()");

    if (context.Request.IsHttps)
    {
        // Tự động nâng cấp mọi tài nguyên http:// sang https:// để tránh lỗi Mixed Content
        headers.TryAdd("Content-Security-Policy", "upgrade-insecure-requests;");
    }

    await next();
});

// Chuyển hướng HTTP sang HTTPS (bỏ qua endpoint /health nội bộ cho Load Balancer / Docker probe)
var enableHttpsRedirect = app.Configuration.GetValue("HttpsRedirection:Enabled", true);
if (enableHttpsRedirect)
{
    app.UseWhen(
        context => !context.Request.Path.StartsWithSegments("/health"),
        subApp => subApp.UseHttpsRedirection());
}

app.UseResponseCompression();

// Phục vụ file tĩnh từ wwwroot với MIME types cho 3D (.glb/.gltf/MediaPipe) và Cache-Control tối ưu ở môi trường Production
var contentTypeProvider = new Microsoft.AspNetCore.StaticFiles.FileExtensionContentTypeProvider();
contentTypeProvider.Mappings[".glb"] = "model/gltf-binary";
contentTypeProvider.Mappings[".gltf"] = "model/gltf+json";
contentTypeProvider.Mappings[".hdr"] = "image/vnd.radiance";
contentTypeProvider.Mappings[".task"] = "application/octet-stream";
contentTypeProvider.Mappings[".wasm"] = "application/wasm";
contentTypeProvider.Mappings[".mjs"] = "application/javascript";

app.UseStaticFiles(new StaticFileOptions
{
    ContentTypeProvider = contentTypeProvider,
    OnPrepareResponse = ctx =>
    {
        var reqPath = ctx.Context.Request.Path;
        var hasVersion = !string.IsNullOrWhiteSpace(ctx.Context.Request.Query["v"]);
        if (reqPath.StartsWithSegments("/models")
            || reqPath.StartsWithSegments("/lib")
            || reqPath.StartsWithSegments("/textures")
            || reqPath.StartsWithSegments("/uploads/3d"))
        {
            ctx.Context.Response.Headers["Cache-Control"] = hasVersion
                ? "public,max-age=31536000,immutable"
                : "public,max-age=3600,must-revalidate";
        }
        else if (hasVersion && (reqPath.StartsWithSegments("/js") || reqPath.StartsWithSegments("/css")))
        {
            ctx.Context.Response.Headers["Cache-Control"] = "public,max-age=31536000,immutable";
        }
        else if (!app.Environment.IsDevelopment())
        {
            var maxAge = (reqPath.StartsWithSegments("/images")
                       || reqPath.StartsWithSegments("/videos"))
                ? "public,max-age=2592000"
                : "public,max-age=604800";
            ctx.Context.Response.Headers["Cache-Control"] = maxAge;
        }
    }
});

app.UseRouting();

app.UseSession();

app.UseAuthorization();

// Health Check Endpoints cho Load Balancer / Reverse Proxy / Uptime Monitor
app.MapGet("/health/live", () => Results.Ok(new { status = "Live", timestamp = DateTime.UtcNow }));
app.MapGet("/health", async (ApplicationDbContext db) =>
{
    try
    {
        var canConnect = await db.Database.CanConnectAsync();
        return canConnect
            ? Results.Ok(new { status = "Healthy", database = "Connected", timestamp = DateTime.UtcNow })
            : Results.StatusCode(StatusCodes.Status503ServiceUnavailable);
    }
    catch
    {
        return Results.StatusCode(StatusCodes.Status503ServiceUnavailable);
    }
});

app.MapControllerRoute(
    name: "default",
    pattern: "{controller=Home}/{action=Index}/{id?}");

// Khởi tạo dữ liệu mặc định (Database Initialization & Seeding) có retry cho cloud startup
var startupLogger = app.Services.GetRequiredService<ILogger<Program>>();
for (int attempt = 1; attempt <= 5; attempt++)
{
    using var scope = app.Services.CreateScope();
    try
    {
        var context = scope.ServiceProvider.GetRequiredService<ApplicationDbContext>();
        DbInitializer.Initialize(context, startupLogger);
        startupLogger.LogInformation("Khởi tạo và đồng bộ dữ liệu thành công (lần thử {Attempt}).", attempt);
        break;
    }
    catch (Exception ex)
    {
        startupLogger.LogError(ex, "Có lỗi xảy ra khi khởi tạo CSDL (lần thử {Attempt}/5).", attempt);
        if (attempt < 5)
        {
            Thread.Sleep(TimeSpan.FromSeconds(2));
        }
    }
}

app.Run();
