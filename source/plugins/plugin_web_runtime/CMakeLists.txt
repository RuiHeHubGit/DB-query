cmake_minimum_required(VERSION 3.16)

include(${CMAKE_SOURCE_DIR}/cmake/XtoolPlugin.cmake)

xtool_add_plugin(plugin_web_runtime
    SOURCES
        src/web_runtime_plugin.cpp
        src/web_plugin_adapter.cpp
        src/web_plugin_api.cpp
        src/web_plugin_bridge.cpp
        src/web_plugin_fs.cpp
        src/web_plugin_mcp_registry.cpp
        src/web_plugin_dbq_capi.cpp
        src/web_plugin_dbq_capi.h
        src/web_plugin_db_clients.cpp
        src/web_plugin_db_runtime.cpp
        src/web_plugin_mysql.cpp
        src/web_plugin_panel.cpp
        src/web_plugin_registry.cpp
        src/web_plugin_sso.cpp
        src/web_plugin_sqlite.cpp
        src/third_party/sqlite3/sqlite3.c
        # Manifest parser is shared host source; host-only dependencies
        # (PluginPermission) resolve through dynamic_lookup on macOS.
        ${CMAKE_SOURCE_DIR}/qt/core/plugin_manager/web_plugin_manifest.cpp
)

# Bundle the public-domain SQLite amalgamation so SQLite connections work
# without any external client or runtime download.
set_source_files_properties(src/third_party/sqlite3/sqlite3.c PROPERTIES LANGUAGE C)
if(NOT MSVC)
    target_compile_options(plugin_web_runtime PRIVATE
        $<$<COMPILE_LANGUAGE:C>:-w>)
endif()
target_compile_definitions(plugin_web_runtime PRIVATE
    SQLITE_OMIT_LOAD_EXTENSION=1
    SQLITE_THREADSAFE=1
    SQLITE_DEFAULT_WAL=0
)

# Client bootstrap injected into plugin pages (kept out of plugin packages).
qt_add_resources(plugin_web_runtime "xtool_sdk"
    PREFIX "/xtool_sdk"
    FILES sdk/xtool.js
)

target_include_directories(plugin_web_runtime PRIVATE
    ${CMAKE_CURRENT_SOURCE_DIR}/src
    ${CMAKE_CURRENT_BINARY_DIR}
    ${CMAKE_SOURCE_DIR}/qt/core/interfaces
    ${CMAKE_SOURCE_DIR}/qt/core/plugin_manager
    ${CMAKE_SOURCE_DIR}/qt/core/runtime_mgr
    ${CMAKE_SOURCE_DIR}/qt/common/platform
    ${CMAKE_SOURCE_DIR}/qt/common/settings
    ${CMAKE_SOURCE_DIR}/qt/common/util
)

# Core/Gui/Widgets plus Network headers. Do not link QtWebEngineWidgets/QtWebChannel
# here; on macOS Network is include-only and symbols resolve from the host.
xtool_plugin_use_qt_modules(plugin_web_runtime Network)
xtool_link_host_symbols(plugin_web_runtime)
