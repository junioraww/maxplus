#define _GNU_SOURCE
#include <dlfcn.h>
#include <fcntl.h>
#include <stdarg.h>
#include <stddef.h>
#include <string.h>
#include <unistd.h>

typedef void *gpointer;
typedef unsigned int guint;

static int is_target_process(void) {
    static int cached = 0; /* 0 = unknown, 1 = yes, -1 = no */
    int state = __atomic_load_n(&cached, __ATOMIC_RELAXED);
    if (state != 0) {
        return state > 0;
    }

    int result = 1;
    char comm[64];
    int fd = open("/proc/self/comm", O_RDONLY);
    if (fd >= 0) {
        ssize_t n = read(fd, comm, sizeof(comm) - 1);
        close(fd);
        if (n > 0) {
            comm[n] = '\0';
            result = (strstr(comm, "WebKit") != NULL
                || strstr(comm, "WebProcess") != NULL
                || strstr(comm, "maxplus") != NULL) ? 1 : -1;
        }
    }

    __atomic_store_n(&cached, result, __ATOMIC_RELAXED);
    return result > 0;
}

static void apply_videorate_fix(gpointer elem, const char *factoryname) {
    if (!elem || !factoryname) {
        return;
    }
    int is_videorate = (strcmp(factoryname, "videorate") == 0);
    int is_video_transform = (strcmp(factoryname, "videoconvert") == 0
        || strcmp(factoryname, "videoscale") == 0
        || strcmp(factoryname, "videobalance") == 0);
    if (!is_videorate && !is_video_transform) {
        return;
    }
    if (!is_target_process()) {
        return;
    }

    typedef void (*g_object_set_fn)(gpointer, const char *, ...);
    static g_object_set_fn fn_set = NULL;
    g_object_set_fn setter = __atomic_load_n(&fn_set, __ATOMIC_RELAXED);
    if (!setter) {
        setter = (g_object_set_fn)dlsym(RTLD_DEFAULT, "g_object_set");
        __atomic_store_n(&fn_set, setter, __ATOMIC_RELAXED);
    }
    if (setter) {
        if (is_videorate) {
            setter(elem, "skip-to-first", 1, (void *)0);
        } else if (is_video_transform) {
            setter(elem, "qos", 0, (void *)0);
        }
    }
}

static const char *get_factory_name(gpointer factory) {
    if (!factory) {
        return NULL;
    }
    typedef const char *(*get_name_fn)(gpointer);
    static get_name_fn fn_name = NULL;
    get_name_fn getter = __atomic_load_n(&fn_name, __ATOMIC_RELAXED);
    if (!getter) {
        getter = (get_name_fn)dlsym(RTLD_DEFAULT, "gst_plugin_feature_get_name");
        __atomic_store_n(&fn_name, getter, __ATOMIC_RELAXED);
    }
    return getter ? getter(factory) : NULL;
}

#define RESOLVE_NEXT(var, type, sym)                                    \
    do {                                                                \
        if (!__atomic_load_n(&(var), __ATOMIC_RELAXED)) {               \
            type next_fn = (type)dlsym(RTLD_NEXT, (sym));               \
            __atomic_store_n(&(var), next_fn, __ATOMIC_RELAXED);        \
        }                                                               \
    } while (0)

gpointer gst_element_factory_make(const char *factoryname, const char *name) {
    typedef gpointer (*fn_t)(const char *, const char *);
    static fn_t real_fn = NULL;
    RESOLVE_NEXT(real_fn, fn_t, "gst_element_factory_make");
    fn_t fn = __atomic_load_n(&real_fn, __ATOMIC_RELAXED);
    if (!fn) {
        return NULL;
    }
    gpointer elem = fn(factoryname, name);
    apply_videorate_fix(elem, factoryname);
    return elem;
}

gpointer gst_element_factory_make_with_properties(
    const char *factoryname,
    guint n,
    const char **names,
    const void *values
) {
    typedef gpointer (*fn_t)(const char *, guint, const char **, const void *);
    static fn_t real_fn = NULL;
    RESOLVE_NEXT(real_fn, fn_t, "gst_element_factory_make_with_properties");
    fn_t fn = __atomic_load_n(&real_fn, __ATOMIC_RELAXED);
    if (!fn) {
        return NULL;
    }
    gpointer elem = fn(factoryname, n, names, values);
    apply_videorate_fix(elem, factoryname);
    return elem;
}

gpointer gst_element_factory_make_valist(
    const char *factoryname,
    const char *first,
    va_list properties
) {
    typedef gpointer (*fn_t)(const char *, const char *, va_list);
    static fn_t real_fn = NULL;
    RESOLVE_NEXT(real_fn, fn_t, "gst_element_factory_make_valist");
    fn_t fn = __atomic_load_n(&real_fn, __ATOMIC_RELAXED);
    if (!fn) {
        return NULL;
    }
    gpointer elem = fn(factoryname, first, properties);
    apply_videorate_fix(elem, factoryname);
    return elem;
}

gpointer gst_element_factory_make_full(const char *factoryname, const char *first, ...) {
    typedef gpointer (*fn_t)(const char *, const char *, va_list);
    static fn_t real_valist = NULL;
    RESOLVE_NEXT(real_valist, fn_t, "gst_element_factory_make_valist");
    fn_t fn = __atomic_load_n(&real_valist, __ATOMIC_RELAXED);
    if (!fn) {
        return NULL;
    }
    va_list args;
    va_start(args, first);
    gpointer elem = fn(factoryname, first, args);
    va_end(args);
    apply_videorate_fix(elem, factoryname);
    return elem;
}

gpointer gst_element_factory_create(gpointer factory, const char *name) {
    typedef gpointer (*fn_t)(gpointer, const char *);
    static fn_t real_fn = NULL;
    RESOLVE_NEXT(real_fn, fn_t, "gst_element_factory_create");
    fn_t fn = __atomic_load_n(&real_fn, __ATOMIC_RELAXED);
    if (!fn) {
        return NULL;
    }
    gpointer elem = fn(factory, name);
    apply_videorate_fix(elem, get_factory_name(factory));
    return elem;
}

gpointer gst_element_factory_create_with_properties(
    gpointer factory,
    guint n,
    const char **names,
    const void *values
) {
    typedef gpointer (*fn_t)(gpointer, guint, const char **, const void *);
    static fn_t real_fn = NULL;
    RESOLVE_NEXT(real_fn, fn_t, "gst_element_factory_create_with_properties");
    fn_t fn = __atomic_load_n(&real_fn, __ATOMIC_RELAXED);
    if (!fn) {
        return NULL;
    }
    gpointer elem = fn(factory, n, names, values);
    apply_videorate_fix(elem, get_factory_name(factory));
    return elem;
}

gpointer gst_element_factory_create_valist(
    gpointer factory,
    const char *first,
    va_list properties
) {
    typedef gpointer (*fn_t)(gpointer, const char *, va_list);
    static fn_t real_fn = NULL;
    RESOLVE_NEXT(real_fn, fn_t, "gst_element_factory_create_valist");
    fn_t fn = __atomic_load_n(&real_fn, __ATOMIC_RELAXED);
    if (!fn) {
        return NULL;
    }
    gpointer elem = fn(factory, first, properties);
    apply_videorate_fix(elem, get_factory_name(factory));
    return elem;
}

gpointer gst_element_factory_create_full(gpointer factory, const char *first, ...) {
    typedef gpointer (*fn_t)(gpointer, const char *, va_list);
    static fn_t real_valist = NULL;
    RESOLVE_NEXT(real_valist, fn_t, "gst_element_factory_create_valist");
    fn_t fn = __atomic_load_n(&real_valist, __ATOMIC_RELAXED);
    if (!fn) {
        return NULL;
    }
    va_list args;
    va_start(args, first);
    gpointer elem = fn(factory, first, args);
    va_end(args);
    apply_videorate_fix(elem, get_factory_name(factory));
    return elem;
}
