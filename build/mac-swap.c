#include <errno.h>
#include <fcntl.h>
#include <inttypes.h>
#include <stdio.h>
#include <sys/stat.h>

static int matches(const char *path, const char *device, const char *inode) {
    struct stat info;
    return lstat(path, &info) == 0 && S_ISDIR(info.st_mode) &&
           (uintmax_t)info.st_dev == strtoumax(device, NULL, 10) &&
           (uintmax_t)info.st_ino == strtoumax(inode, NULL, 10);
}

int main(int argc, char **argv) {
    if (argc != 7 || !matches(argv[1], argv[3], argv[4]) || !matches(argv[2], argv[5], argv[6])) {
        fputs("Squad app paths changed before exchange.\n", stderr);
        return 1;
    }
    if (renameatx_np(AT_FDCWD, argv[1], AT_FDCWD, argv[2], RENAME_SWAP) != 0) {
        perror("Could not exchange Squad applications");
        return 1;
    }
    return 0;
}
