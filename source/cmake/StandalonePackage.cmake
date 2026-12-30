# Package a standalone xtool application profile (miruimi / db-query).
#
# Invoked by the `package_standalone` target in cmake/XtoolQt.cmake. Expected -D vars:
#   APP_ID, EXE_FILE, PLUGIN_DLL, WEB_PACKAGE_SRC (optional), BUILD_DIR, SOURCE_DIR,
#   STAGE_DIR, ZIP_PATH, OUTPUT_ROOT, QT_DEPLOY_TOOL (optional), PLATFORM
cmake_minimum_required(VERSION 3.16)

foreach(_req APP_ID EXE_FILE PLUGIN_DLL BUILD_DIR STAGE_DIR PLATFORM)
    if(NOT DEFINED ${_req} OR "${${_req}}" STREQUAL "")
        message(FATAL_ERROR "StandalonePackage.cmake: missing required variable ${_req}")
    endif()
endforeach()

if(NOT EXISTS "${EXE_FILE}")
    message(FATAL_ERROR "StandalonePackage.cmake: executable not found: ${EXE_FILE}")
endif()
if(NOT EXISTS "${PLUGIN_DLL}")
    message(FATAL_ERROR "StandalonePackage.cmake: plugin not found: ${PLUGIN_DLL}")
endif()

message(STATUS "Packaging standalone app '${APP_ID}' -> ${STAGE_DIR}")
file(REMOVE_RECURSE "${STAGE_DIR}")
file(MAKE_DIRECTORY "${STAGE_DIR}/plugins")

if(PLATFORM STREQUAL "macos")
    # EXE_FILE lives in <name>.app/Contents/MacOS/<name>; copy the whole bundle.
    get_filename_component(_exe_dir "${EXE_FILE}" DIRECTORY)
    get_filename_component(_contents_dir "${_exe_dir}" DIRECTORY)
    get_filename_component(_bundle_dir "${_contents_dir}" DIRECTORY)
    if(_bundle_dir MATCHES "\\.app$")
        get_filename_component(_bundle_name "${_bundle_dir}" NAME)
        file(COPY "${_bundle_dir}" DESTINATION "${STAGE_DIR}")
        set(_stage_app "${STAGE_DIR}/${_bundle_name}")
        file(COPY "${PLUGIN_DLL}" DESTINATION "${_stage_app}/Contents/MacOS/plugins")
        set(_deploy_target "${_stage_app}")
        if(QT_DEPLOY_TOOL AND EXISTS "${QT_DEPLOY_TOOL}")
            execute_process(
                COMMAND "${QT_DEPLOY_TOOL}" "${_stage_app}"
                RESULT_VARIABLE _deploy_rc
            )
            if(NOT _deploy_rc EQUAL 0)
                message(WARNING "macdeployqt failed with exit code ${_deploy_rc}")
            endif()
        endif()
    else()
        file(COPY "${EXE_FILE}" DESTINATION "${STAGE_DIR}")
        file(COPY "${PLUGIN_DLL}" DESTINATION "${STAGE_DIR}/plugins")
    endif()
else()
    get_filename_component(_exe_name "${EXE_FILE}" NAME)
    file(COPY "${EXE_FILE}" DESTINATION "${STAGE_DIR}")
    file(COPY "${PLUGIN_DLL}" DESTINATION "${STAGE_DIR}/plugins")

    # Copy data/catalog/i18n/resource produced next to the built executable.
    foreach(_dir data i18n resource)
        if(EXISTS "${BUILD_DIR}/${_dir}")
            file(COPY "${BUILD_DIR}/${_dir}" DESTINATION "${STAGE_DIR}")
        endif()
    endforeach()

    if(PLATFORM STREQUAL "windows")
        # Qt runtime DLLs and plugins deployed by the xtool POST_BUILD step.
        file(GLOB _runtime_dlls "${BUILD_DIR}/*.dll")
        foreach(_dll IN LISTS _runtime_dlls)
            file(COPY "${_dll}" DESTINATION "${STAGE_DIR}")
        endforeach()
        foreach(_dir platforms styles imageformats iconengines networkinformation
                     tls generic webview translations resources)
            if(EXISTS "${BUILD_DIR}/${_dir}")
                file(COPY "${BUILD_DIR}/${_dir}" DESTINATION "${STAGE_DIR}")
            endif()
        endforeach()

        if(QT_DEPLOY_TOOL AND EXISTS "${QT_DEPLOY_TOOL}")
            execute_process(
                COMMAND "${QT_DEPLOY_TOOL}" --no-translations
                        --exclude-plugins qopensslbackend
                        "${STAGE_DIR}/${_exe_name}"
                WORKING_DIRECTORY "${STAGE_DIR}"
                RESULT_VARIABLE _deploy_rc
            )
            if(NOT _deploy_rc EQUAL 0)
                message(WARNING "windeployqt failed with exit code ${_deploy_rc}")
            endif()
        endif()
        if(EXISTS "${SOURCE_DIR}/third_party/webview2/build/native/x64/WebView2Loader.dll"
           AND NOT EXISTS "${STAGE_DIR}/WebView2Loader.dll")
            file(COPY "${SOURCE_DIR}/third_party/webview2/build/native/x64/WebView2Loader.dll"
                 DESTINATION "${STAGE_DIR}")
        endif()
    else()
        # Linux: keep Qt from the system install; copy the helper scenes module if built.
        if(EXISTS "${BUILD_DIR}/xtool_webengine_view.so")
            file(COPY "${BUILD_DIR}/xtool_webengine_view.so" DESTINATION "${STAGE_DIR}")
        endif()
    endif()
endif()

# Bundle web plugin package (DB Query): <app>/plugins-web/<id>/.
if(DEFINED WEB_PACKAGE_SRC AND NOT "${WEB_PACKAGE_SRC}" STREQUAL ""
   AND EXISTS "${WEB_PACKAGE_SRC}/plugin.json")
    # plugin.json id is db-query-web; the package directory name must match it.
    file(READ "${WEB_PACKAGE_SRC}/plugin.json" _pkg_json)
    if(_pkg_json MATCHES "\"id\"[ \t\r\n]*:[ \t\r\n]*\"([^\"]+)\"")
        set(_web_id "${CMAKE_MATCH_1}")
    else()
        set(_web_id "db-query-web")
    endif()
    file(REMOVE_RECURSE "${STAGE_DIR}/plugins-web/${_web_id}")
    file(MAKE_DIRECTORY "${STAGE_DIR}/plugins-web/${_web_id}")
    file(COPY "${WEB_PACKAGE_SRC}/" DESTINATION "${STAGE_DIR}/plugins-web/${_web_id}")
endif()

# Optional README for end users.
file(WRITE "${STAGE_DIR}/README.txt"
    "This folder is a standalone build. Run ${APP_ID} in this folder.\n")

if(DEFINED ZIP_PATH AND NOT "${ZIP_PATH}" STREQUAL "")
    get_filename_component(_zip_dir "${ZIP_PATH}" DIRECTORY)
    get_filename_component(_zip_name "${ZIP_PATH}" NAME)
    get_filename_component(_stage_dir_name "${STAGE_DIR}" NAME)
    file(MAKE_DIRECTORY "${_zip_dir}")
    file(REMOVE "${ZIP_PATH}")
    execute_process(
        COMMAND "${CMAKE_COMMAND}" -E tar cf "${_zip_name}" --format=zip "${_stage_dir_name}"
        WORKING_DIRECTORY "${_zip_dir}"
        RESULT_VARIABLE _tar_rc
    )
    if(NOT _tar_rc EQUAL 0)
        message(WARNING "Failed to create zip archive ${ZIP_PATH}")
    else()
        message(STATUS "Created archive: ${ZIP_PATH}")
    endif()
endif()

message(STATUS "Standalone package ready: ${STAGE_DIR}")
